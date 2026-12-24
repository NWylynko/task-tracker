import {
  BucketAlreadyOwnedByYou,
  CreateBucketCommand,
  S3Client,
} from "@aws-sdk/client-s3";

/**
 * Throwaway credentials for the local versitygw in docker-compose, CI and
 * the test suites. They protect nothing: the server only ever runs on a
 * developer's machine or a CI runner. Never reuse them anywhere real.
 */
export const DEV_S3 = {
  image:
    "versity/versitygw:v1.12.0@sha256:6c597c8e9f7aa4ea25ebc1c414349949d1b385a08eac84705e1ec2a876bb8158",
  accessKeyId: "tracker-dev-only-access-key",
  secretAccessKey: "tracker-dev-only-secret-key",
  region: "us-east-1",
} as const;

/** Creates the bucket if it doesn't exist yet. */
export async function ensureBucket(endpoint: string, bucket: string) {
  const client = new S3Client({
    endpoint,
    region: DEV_S3.region,
    forcePathStyle: true,
    credentials: {
      accessKeyId: DEV_S3.accessKeyId,
      secretAccessKey: DEV_S3.secretAccessKey,
    },
  });
  try {
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
  } catch (error) {
    if (!(error instanceof BucketAlreadyOwnedByYou)) throw error;
  } finally {
    client.destroy();
  }
}
