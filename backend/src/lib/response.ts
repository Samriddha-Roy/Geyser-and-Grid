import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
} from "aws-lambda";
import type { ZodError } from "zod";
import type { ApiErrorResponse } from "@shared/index";

const JSON_HEADERS = {
  "content-type": "application/json",
};

export function jsonResponse(
  statusCode: number,
  body: unknown
): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode,
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  };
}

export function ok(body: unknown): APIGatewayProxyStructuredResultV2 {
  return jsonResponse(200, body);
}

export function created(body: unknown): APIGatewayProxyStructuredResultV2 {
  return jsonResponse(201, body);
}

function errorResponse(
  statusCode: number,
  message: string,
  code?: string,
  details?: unknown
): APIGatewayProxyStructuredResultV2 {
  const payload: ApiErrorResponse = {
    error: message,
    ...(code ? { code } : {}),
    ...(details !== undefined ? { details } : {}),
  };
  return jsonResponse(statusCode, payload);
}

export function badRequest(
  message: string,
  details?: unknown,
  code = "BAD_REQUEST"
): APIGatewayProxyStructuredResultV2 {
  return errorResponse(400, message, code, details);
}

export function notFound(
  message: string,
  code = "NOT_FOUND"
): APIGatewayProxyStructuredResultV2 {
  return errorResponse(404, message, code);
}

export function conflict(
  message: string,
  details?: unknown,
  code = "CONFLICT"
): APIGatewayProxyStructuredResultV2 {
  return errorResponse(409, message, code, details);
}

export function methodNotAllowed(
  method: string | undefined
): APIGatewayProxyStructuredResultV2 {
  return errorResponse(
    405,
    `Method ${method ?? "UNKNOWN"} not allowed`,
    "METHOD_NOT_ALLOWED"
  );
}

export function internalError(
  message = "Internal server error"
): APIGatewayProxyStructuredResultV2 {
  return errorResponse(500, message, "INTERNAL_ERROR");
}

export function validationError(
  error: ZodError
): APIGatewayProxyStructuredResultV2 {
  return badRequest(
    "Validation failed",
    error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    })),
    "VALIDATION_ERROR"
  );
}

export function parseJsonBody(rawBody: string | undefined):
  | { ok: true; data: unknown }
  | { ok: false; response: APIGatewayProxyStructuredResultV2 } {
  if (!rawBody) {
    return { ok: false, response: badRequest("Request body is required") };
  }
  try {
    return { ok: true, data: JSON.parse(rawBody) };
  } catch {
    return { ok: false, response: badRequest("Malformed JSON body") };
  }
}

export function withErrorHandling(
  fn: (
    event: APIGatewayProxyEventV2
  ) => Promise<APIGatewayProxyStructuredResultV2>
): (event: APIGatewayProxyEventV2) => Promise<APIGatewayProxyStructuredResultV2> {
  return async (event) => {
    try {
      return await fn(event);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unhandled Lambda error";
      console.error(
        JSON.stringify({
          level: "error",
          requestId: event.requestContext?.requestId,
          method: event.requestContext?.http?.method,
          path: event.rawPath,
          message,
        })
      );
      return internalError();
    }
  };
}
