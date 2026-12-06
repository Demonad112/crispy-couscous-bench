"""Public HTTPS bridge for the private PoB2 Lambda."""
import base64
import binascii
import json
import os
import re
import time
import uuid
from xml.etree import ElementTree

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

WORKER = os.environ["WORKER"]
TABLE = os.environ["SLOTS_TABLE"]
BUCKET = os.environ["JOBS_BUCKET"]
MAX_BODY = 512 * 1024
MAX_XML = 384 * 1024
SLOTS = 3
OPERATIONS = {
    "review", "scan", "support_options", "compare", "apply", "verify", "parity",
    "evidence", "advisor", "advisor_export",
}
AUTO_CONFIG = {f"/autoconfig/{name}" for name in ("inspect", "plan", "apply", "compare", "export")}
POST_ROUTES = {"/api/calc", "/api/workbench", *AUTO_CONFIG}
# Configured per stage after measuring the worker.
ASYNC = set(os.environ.get("ASYNC_CALCULATIONS", "").split(","))
LAMBDA = boto3.client("lambda", config=Config(read_timeout=100, retries={"total_max_attempts": 1}))
DDB = boto3.client("dynamodb")
S3 = boto3.client("s3")


class RequestError(Exception):
    def __init__(self, status, message):
        self.status = status
        super().__init__(message)


def reply(status, body):
    return {
        "statusCode": status,
        "headers": {"content-type": "application/json", "cache-control": "no-store"},
        "body": json.dumps(body, separators=(",", ":")),
    }


def validate(event, path):
    content_type = event.get("headers", {}).get("content-type", "").split(";")[0].strip()
    if content_type.lower() != "application/json":
        raise RequestError(415, "Send a JSON request.")
    raw = event.get("body") or ""
    if len(raw) > MAX_BODY * 4 // 3 + 4:
        raise RequestError(413, "Build request is too large.")
    try:
        raw = base64.b64decode(raw, validate=True) if event.get("isBase64Encoded") else raw.encode()
        if len(raw) > MAX_BODY:
            raise RequestError(413, "Build request is too large.")
        payload = json.loads(raw)
    except (ValueError, RecursionError, binascii.Error):
        raise RequestError(400, "Invalid JSON request.") from None
    if not isinstance(payload, dict):
        raise RequestError(400, "Expected a JSON object.")
    xml = payload.get("xml")
    if not isinstance(xml, str) or re.search(r"<!\s*(?:DOCTYPE|ENTITY)", xml, re.IGNORECASE):
        raise RequestError(400, "Send decoded Path of Building 2 XML without a document type.")
    try:
        if len(xml.encode()) > MAX_XML:
            raise RequestError(413, "Build XML is too large.")
        if ElementTree.fromstring(xml).tag != "PathOfBuilding2":
            raise RequestError(400, "Expected a Path of Building 2 export.")
    except (UnicodeError, ElementTree.ParseError):
        raise RequestError(400, "Invalid build XML.") from None
    op = payload.get("operation")
    if path == "/api/workbench" and (not isinstance(op, str) or op not in OPERATIONS):
        raise RequestError(400, "Unknown Workbench operation.")
    return payload


def acquire(owner):
    now = int(time.time())
    for slot in range(SLOTS):
        key = {"slot": {"N": str(slot)}}
        try:
            DDB.put_item(
                TableName=TABLE, Item={**key, "owner": {"S": owner}, "expires": {"N": str(now + 130)}},
                ConditionExpression="attribute_not_exists(#slot) OR expires < :now",
                ExpressionAttributeNames={"#slot": "slot"},
                ExpressionAttributeValues={":now": {"N": str(now)}},
            )
            return key
        except DDB.exceptions.ConditionalCheckFailedException:
            continue
    raise RequestError(429, "The native worker is busy. Wait briefly and retry.")


def release(key, owner):
    try:
        DDB.delete_item(TableName=TABLE, Key=key, ConditionExpression="#owner = :owner",
                        ExpressionAttributeNames={"#owner": "owner"},
                        ExpressionAttributeValues={":owner": {"S": owner}})
    except ClientError:
        # The lease expires even if cleanup cannot complete.
        pass


def invoke_worker(path, payload=None):
    method = "GET" if payload is None else "POST"
    event = {
        "version": "2.0", "routeKey": "$default", "rawPath": path, "rawQueryString": "",
        "headers": {"host": "localhost", "content-type": "application/json"},
        "requestContext": {"http": {
            "method": method, "path": path, "protocol": "HTTP/1.1",
            "sourceIp": "127.0.0.1", "userAgent": "PoB2 public API",
        }},
        "isBase64Encoded": False,
    }
    if payload is not None:
        event["body"] = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    result = LAMBDA.invoke(FunctionName=WORKER, Payload=json.dumps(event, ensure_ascii=False).encode())
    with result["Payload"] as stream:
        worker = json.load(stream)
    if result.get("FunctionError") or worker.get("statusCode", 500) >= 500:
        return reply(503, {"error": "Native calculation failed. Please retry."})
    return reply(worker["statusCode"], json.loads(worker["body"]))


def save_job(job, status, **data):
    S3.put_object(Bucket=BUCKET, Key=f"jobs/{job}", ContentType="application/json",
                  Body=json.dumps({"status": status, **data}).encode())


def job_status(job):
    if not re.fullmatch(r"[a-f0-9]{32}", job):
        raise RequestError(404, "Unknown calculation.")
    try:
        with S3.get_object(Bucket=BUCKET, Key=f"jobs/{job}")["Body"] as stream:
            data = json.load(stream)
    except ClientError as error:
        if error.response["Error"]["Code"] in {"NoSuchKey", "AccessDenied"}:
            raise RequestError(404, "Unknown calculation.") from None
        raise
    if data["expires"] < time.time():
        raise RequestError(404, "Calculation expired. Please retry.")
    if data["status"] == "complete":
        return data["response"]
    if data["started"] + 115 < time.time():
        raise RequestError(503, "Native calculation timed out. Please retry.")
    return reply(202, {"job_id": job, "status": data["status"]})


def run_job(event):
    job, slot, started = event["job"], event["slot"], event["started"]
    expires = started + 900
    try:
        if time.time() - started > 15:
            result = reply(503, {"error": "Native calculation could not start. Please retry."})
        else:
            save_job(job, "running", started=started, expires=expires)
            result = invoke_worker(event["path"], event["payload"])
    except Exception:
        result = reply(503, {"error": "Native calculation failed. Please retry."})
    finally:
        release(slot, job)
    save_job(job, "complete", expires=expires, response=result)


def handle(event, context):
    if event.get("internal") == "calculate":
        run_job(event)
        return
    route = event.get("routeKey", "")
    if route == "GET /health":
        return invoke_worker("/health")
    if route == "GET /jobs/{id}":
        return job_status(event.get("pathParameters", {}).get("id", ""))
    path = route.removeprefix("POST ")
    if not route.startswith("POST ") or path not in POST_ROUTES:
        raise RequestError(404, "Unknown calculation route.")
    payload = validate(event, path)
    calculation = payload.get("operation") if path == "/api/workbench" else path
    modifiers = payload.get("what_if_mods")
    what_if = path == "/api/calc" and isinstance(modifiers, list) and bool(modifiers)
    identifier = uuid.uuid4().hex
    slot = acquire(identifier)
    queued = False
    try:
        if calculation in ASYNC or what_if:
            started = int(time.time())
            save_job(identifier, "queued", started=started, expires=started + 900)
            LAMBDA.invoke(FunctionName=context.function_name, InvocationType="Event",
                          Payload=json.dumps({"internal": "calculate", "job": identifier, "slot": slot,
                                              "started": started, "path": path, "payload": payload},
                                             ensure_ascii=False, separators=(",", ":")).encode())
            queued = True
            return reply(202, {"job_id": identifier, "status": "queued"})
        return invoke_worker(path, payload)
    finally:
        if not queued:
            release(slot, identifier)


def handler(event, context):
    try:
        return handle(event, context)
    except RequestError as error:
        return reply(error.status, {"error": str(error)})
    except Exception:
        print("Public API request failed", context.aws_request_id)
        return reply(503, {"error": "Native calculation unavailable. Please retry."})
