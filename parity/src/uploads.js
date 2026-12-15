import { createReadStream } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

const serviceForPath = (filename) => ({ users:"identity",groups:"community",translations:"prayer",library:"content" })[filename.split("/",1)[0]];

function clientFromEnvironment(environment, service) {
  const prefix=service.toUpperCase();
  const bucket = environment[`${prefix}_S3_BUCKET`] ?? environment.LEGACY_UPLOADS_BUCKET;
  if (!bucket) throw new Error(`${prefix}_S3_BUCKET (or LEGACY_UPLOADS_BUCKET) is required unless --skip-upload-transfer is used`);
  const accessKeyId=environment[`${prefix}_S3_ACCESS_KEY`] ?? environment.AWS_ACCESS_KEY_ID;
  const secretAccessKey=environment[`${prefix}_S3_SECRET_KEY`] ?? environment.AWS_SECRET_ACCESS_KEY;
  return {
    bucket,
    client: new S3Client({
      region: environment[`${prefix}_S3_REGION`] ?? environment.AWS_REGION ?? "us-east-1",
      endpoint: environment[`${prefix}_S3_INTERNAL_ENDPOINT`] ?? environment.LEGACY_UPLOADS_S3_ENDPOINT,
      forcePathStyle: (environment[`${prefix}_S3_FORCE_PATH_STYLE`] ?? environment.S3_FORCE_PATH_STYLE ?? "true") !== "false",
      credentials: accessKeyId
        ? { accessKeyId, secretAccessKey }
        : undefined,
    }),
  };
}

export async function transferUploads({ uploads, excludedPaths = new Set(), environment = process.env, createClient = clientFromEnvironment }) {
  const clients=new Map();
  const result = { uploaded: 0, metadataVerified: 0, verified: 0, skippedOrphans: excludedPaths.size, bytes: 0, perService:{} };
  for (const file of uploads.files) {
    if (excludedPaths.has(file.path)) continue;
    const service=serviceForPath(file.path);
    if (!service) throw new Error(`No target storage service for ${file.path}`);
    if (!clients.has(service)) clients.set(service,createClient(environment,service));
    const {client,bucket}=clients.get(service);
    result.perService[service]??={uploaded:0,metadataVerified:0,verified:0,bytes:0,bucket};
    const key = `legacy/${file.path}`;
    await client.send(new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: createReadStream(path.join(uploads.root, file.path)),
      ContentType: file.mimeType,
      ContentLength: file.sizeBytes,
      Metadata: { sha256: file.checksumSha256, legacy_path: file.path },
    }));
    result.uploaded += 1;
    result.bytes += file.sizeBytes;
    result.perService[service].uploaded += 1;
    result.perService[service].bytes += file.sizeBytes;
    const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    if (Number(head.ContentLength) !== file.sizeBytes || head.Metadata?.sha256 !== file.checksumSha256) {
      throw new Error(`Uploaded object verification failed: ${file.path}`);
    }
    result.metadataVerified += 1;
    result.perService[service].metadataVerified += 1;
    const { Body } = await client.send(new GetObjectCommand({
      Bucket: bucket, Key: key, IfMatch: head.ETag,
    }));
    await verifyBytes(Body, file);
    result.verified += 1;
    result.perService[service].verified += 1;
  }
  return result;
}

export async function verifyBytes(body, file) {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > file.sizeBytes) throw new Error(`Oversized object: ${file.path}`);
    hash.update(chunk);
  }
  if (size !== file.sizeBytes || hash.digest("hex") !== file.checksumSha256) {
    throw new Error(`Object bytes mismatch: ${file.path}`);
  }
}
