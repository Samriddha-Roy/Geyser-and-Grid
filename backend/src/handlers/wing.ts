import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
} from "aws-lambda";
import { z } from "zod";
import { SlotDateSchema, WingConfigSchema } from "@shared/index";
import { getDynamoDocClient, getTableName, isRecord } from "../lib/clients";
import {
  methodNotAllowed,
  notFound,
  ok,
  parseJsonBody,
  validationError,
  withErrorHandling,
} from "../lib/response";
import {
  WING_CONFIG_SK,
  getAppTimezone,
  getTodayDateString,
  mergeWingSlotStatuses,
  queryWingDailySlots,
  wingPk,
} from "../lib/slots";

const WingStatusQuerySchema = z.object({
  wingId: z.string().min(1, "wingId is required"),
  date: SlotDateSchema.optional(),
});

async function handleGetWing(
  event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> {
  const parsed = WingStatusQuerySchema.safeParse({
    wingId:
      event.pathParameters?.wingId ?? event.queryStringParameters?.wingId ?? "",
    date: event.queryStringParameters?.date,
  });

  if (!parsed.success) {
    return validationError(parsed.error);
  }

  const { wingId } = parsed.data;
  const slotDate = parsed.data.date ?? getTodayDateString(getAppTimezone());
  const tableName = getTableName();
  const ddb = getDynamoDocClient();

  const wingResult = await ddb.send(
    new GetCommand({
      TableName: tableName,
      Key: { PK: wingPk(wingId), SK: WING_CONFIG_SK },
    })
  );

  if (!wingResult.Item) {
    return notFound(`Wing "${wingId}" not found`, "WING_NOT_FOUND");
  }

  const wing = WingConfigSchema.parse(wingResult.Item);
  const slotRecords = await queryWingDailySlots(tableName, wingId, slotDate);
  const slots = mergeWingSlotStatuses(
    wing.maxWatts,
    wing.slotDurationMinutes,
    slotRecords
  );

  return ok({
    wingId: wing.wingId,
    date: slotDate,
    maxWatts: wing.maxWatts,
    slotDurationMinutes: wing.slotDurationMinutes,
    slots,
  });
}

async function handlePutWardenConfig(
  event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> {
  const parsedBody = parseJsonBody(event.body);
  if (!parsedBody.ok) return parsedBody.response;

  const wingIdFromPath = event.pathParameters?.wingId;
  const rawPayload = isRecord(parsedBody.data)
    ? {
        ...parsedBody.data,
        ...(wingIdFromPath ? { wingId: wingIdFromPath } : {}),
      }
    : parsedBody.data;

  const parsed = WingConfigSchema.safeParse(rawPayload);
  if (!parsed.success) {
    return validationError(parsed.error);
  }

  const config = parsed.data;
  const ddb = getDynamoDocClient();

  await ddb.send(
    new PutCommand({
      TableName: getTableName(),
      Item: {
        PK: wingPk(config.wingId),
        SK: WING_CONFIG_SK,
        entityType: "WING_CONFIG",
        wingId: config.wingId,
        maxWatts: config.maxWatts,
        slotDurationMinutes: config.slotDurationMinutes,
        updatedAt: new Date().toISOString(),
      },
    })
  );

  return ok({ wing: config });
}

export const handler = withErrorHandling(
  async (
    event: APIGatewayProxyEventV2
  ): Promise<APIGatewayProxyStructuredResultV2> => {
    const method = event.requestContext.http.method;
    if (method === "GET") return handleGetWing(event);
    if (method === "PUT") return handlePutWardenConfig(event);
    return methodNotAllowed(method);
  }
);
