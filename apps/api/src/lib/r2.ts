import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
} from "@aws-sdk/client-s3";

const endpoint = process.env.R2_ENDPOINT;
const accessKeyId = process.env.R2_ACCESS_KEY_ID;
const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
export const R2_BUCKET = process.env.R2_BUCKET ?? "aintonlyai-media";
export const R2_PUBLIC_URL = process.env.R2_PUBLIC_URL ?? "";

export const r2Enabled = Boolean(endpoint && accessKeyId && secretAccessKey);

export const r2 = r2Enabled
  ? new S3Client({
      region: "auto",
      endpoint,
      credentials: { accessKeyId: accessKeyId!, secretAccessKey: secretAccessKey! },
    })
  : null;

export function publicUrl(key: string): string {
  if (!R2_PUBLIC_URL) return key;
  return `${R2_PUBLIC_URL.replace(/\/$/, "")}/${key}`;
}

export async function uploadBuffer(
  key: string,
  body: Buffer,
  contentType: string,
): Promise<string> {
  if (!r2) throw new Error("R2 is not configured");
  await r2.send(
    new PutObjectCommand({
      Bucket: R2_BUCKET,
      Key: key,
      Body: body,
      ContentType: contentType,
    }),
  );
  return publicUrl(key);
}

export async function deleteObject(key: string): Promise<void> {
  if (!r2) throw new Error("R2 is not configured");
  await r2.send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: key }));
}

export { GetObjectCommand };
