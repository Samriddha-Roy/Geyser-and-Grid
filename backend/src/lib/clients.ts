import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { SchedulerClient } from "@aws-sdk/client-scheduler";
import { SNSClient } from "@aws-sdk/client-sns";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";

let ddbDocClient: DynamoDBDocumentClient | null = null;
let schedulerClient: SchedulerClient | null = null;
let snsClient: SNSClient | null = null;

export function getDynamoDocClient(): DynamoDBDocumentClient {
  if (!ddbDocClient) {
    ddbDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
      marshallOptions: {
        removeUndefinedValues: true,
      },
    });
  }
  return ddbDocClient;
}

export function getSchedulerClient(): SchedulerClient {
  if (!schedulerClient) {
    schedulerClient = new SchedulerClient({});
  }
  return schedulerClient;
}

export function getSnsClient(): SNSClient {
  if (!snsClient) {
    snsClient = new SNSClient({});
  }
  return snsClient;
}

export function getRequiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing ${name} environment variable`);
  }
  return value;
}

export function getTableName(): string {
  return getRequiredEnv("TABLE_NAME");
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isConditionalCheckFailed(error: unknown): boolean {
  return isRecord(error) && error.name === "ConditionalCheckFailedException";
}
