import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import postgres from "postgres";
import { v7 as uuidv7 } from "uuid";
import { DEV_S3 } from "../../support/s3";
import { DATABASE_URL, S3_BUCKET, S3_ENDPOINT } from "./settings";

/**
 * Stores an attachment the way the app does (bytes in S3, a row in
 * Postgres), for testing the serving route until the web upload (TT-12)
 * and MCP tools (TT-13) exist.
 */
export async function seedAttachment(
  itemKey: string,
  file: { filename: string; contentType: string; bytes: Uint8Array },
) {
  const id = uuidv7();
  const storageKey = `attachments/${id}`;
  const client = new S3Client({
    endpoint: S3_ENDPOINT,
    region: DEV_S3.region,
    forcePathStyle: true,
    credentials: {
      accessKeyId: DEV_S3.accessKeyId,
      secretAccessKey: DEV_S3.secretAccessKey,
    },
  });
  try {
    await client.send(
      new PutObjectCommand({
        Bucket: S3_BUCKET,
        Key: storageKey,
        Body: file.bytes,
        ContentType: file.contentType,
      }),
    );
  } finally {
    client.destroy();
  }
  const [projectKey, number] = itemKey.split("-");
  const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
  try {
    await sql`
      insert into attachments
        (id, item_id, uploader_kind, uploader_name, filename, content_type, size, storage_key)
      select ${id}, items.id, 'owner', 'Owner', ${file.filename}, ${file.contentType},
             ${file.bytes.length}, ${storageKey}
      from items join projects on projects.id = items.project_id
      where projects.key = ${projectKey ?? ""} and items.number = ${Number(number)}`;
  } finally {
    await sql.end();
  }
  return { id, url: `/attachments/${id}` };
}

/** A valid 1×1 transparent PNG. */
export const TINY_PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  ),
  (char) => char.charCodeAt(0),
);
