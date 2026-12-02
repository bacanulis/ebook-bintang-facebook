
import { neon } from "@neondatabase/serverless";
import {
  S3Client,
  GetObjectCommand
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const VALID_PRODUCT_PRICES = [49000, 79000];
const DOWNLOAD_EXPIRES_SECONDS = 300;

function getR2Client() {
  const required = [
    "R2_ENDPOINT",
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY"
  ];

  for (const name of required) {
    if (!process.env[name]) {
      throw new Error(`Missing environment variable: ${name}`);
    }
  }

  return new S3Client({
    region: "auto",
    endpoint: process.env.R2_ENDPOINT,
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY
    }
  });
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });
  }

  try {
    const orderId = req.query?.order_id;

    if (
      typeof orderId !== "string" ||
      !/^CG-[a-zA-Z0-9-]+$/.test(orderId)
    ) {
      return res.status(400).json({
        success: false,
        message: "Nomor pesanan tidak valid."
      });
    }

    const databaseUrl = process.env.DATABASE_URL;
    const bucketName = process.env.R2_BUCKET_NAME;
    const objectKey = process.env.R2_OBJECT_KEY;

    if (!databaseUrl || !bucketName || !objectKey) {
      throw new Error("Download configuration is incomplete.");
    }

    const sql = neon(databaseUrl);

    const result = await sql`
      SELECT
        order_id,
        payment_status,
        amount,
        currency
      FROM orders
      WHERE order_id = ${orderId}
      LIMIT 1
    `;

    if (result.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Pesanan tidak ditemukan."
      });
    }

    const order = result[0];

    if (
      order.payment_status !== "paid" ||
      !VALID_PRODUCT_PRICES.includes(Number(order.amount)) ||
      order.currency !== "IDR"
    ) {
      return res.status(403).json({
        success: false,
        message: "Pembayaran belum terverifikasi."
      });
    }

    const r2 = getR2Client();

    const command = new GetObjectCommand({
      Bucket: bucketName,
      Key: objectKey,
      ResponseContentType: "application/zip",
      ResponseContentDisposition:
        'attachment; filename="CreatorGuide.zip"'
    });

    const downloadUrl = await getSignedUrl(
      r2,
      command,
      {
        expiresIn: DOWNLOAD_EXPIRES_SECONDS
      }
    );

    return res.status(200).json({
      success: true,
      message: "Tautan download berhasil dibuat.",
      order_id: order.order_id,
      download_url: downloadUrl,
      expires_in: DOWNLOAD_EXPIRES_SECONDS
    });

  } catch (error) {
    console.error(
      "Create download error:",
      error.message
    );

    return res.status(500).json({
      success: false,
      message: "Gagal membuat tautan download."
    });
  }
}
