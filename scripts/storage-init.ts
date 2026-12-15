/**
 * Creates the attachments bucket named by S3_BUCKET if it doesn't exist.
 * For local development (`pnpm storage:init` after `docker compose up`); in
 * production you create the bucket and its credentials yourself.
 */
import {
  BucketAlreadyOwnedByYou,
  CreateBucketCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { s3Settings } from "@/server/env";

const settings = s3Settings();
if (!settings) {
  console.error(
    "Attachments are turned off: set S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY (see .env.example).",
  );
  process.exit(1);
}

const client = new S3Client({
  endpoint: settings.endpoint,
  region: settings.region,
  forcePathStyle: settings.forcePathStyle,
  credentials: {
    accessKeyId: settings.accessKeyId,
    secretAccessKey: settings.secretAccessKey,
  },
});

try {
  await client.send(new CreateBucketCommand({ Bucket: settings.bucket }));
  console.log(`Created bucket ${settings.bucket}.`);
} catch (error) {
  if (error instanceof BucketAlreadyOwnedByYou) {
    console.log(`Bucket ${settings.bucket} already exists.`);
  } else {
    console.error(error);
    process.exit(1);
  }
} finally {
  client.destroy();
}
