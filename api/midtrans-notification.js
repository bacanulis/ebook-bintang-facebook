
import { neon } from "@neondatabase/serverless";
import { createHash, timingSafeEqual } from "node:crypto";

const PRODUCT_PRICE = 49000;

function verifySignature(body, secret) {
  const {
    order_id,
    status_code,
    gross_amount,
    signature_key
  } = body;

  if (
    !order_id ||
    !status_code ||
    !gross_amount ||
    !signature_key ||
    typeof signature_key !== "string"
  ) {
    return false;
  }

  const expected = createHash("sha512")
    .update(
      order_id + status_code + gross_amount + secret
    )
    .digest("hex");

  if (!/^[a-f0-9]{128}$/i.test(signature_key)) {
    return false;
  }

  return timingSafeEqual(
    Buffer.from(expected, "hex"),
    Buffer.from(signature_key, "hex")
  );
}

function getPaymentStatus(transactionStatus, fraudStatus) {
  if (
    transactionStatus === "settlement" ||
    (
      transactionStatus === "capture" &&
      fraudStatus === "accept"
    )
  ) {
    return "paid";
  }

  if (transactionStatus === "pending") return "pending";
  if (transactionStatus === "deny") return "failed";
  if (transactionStatus === "expire") return "expired";
  if (transactionStatus === "cancel") return "cancelled";

  return null;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });
  }

  try {
    const body = req.body || {};

    const secret = process.env.MIDTRANS_SIGNATURE_SECRET_KEY;
    const databaseUrl = process.env.DATABASE_URL;

    if (!secret || !databaseUrl) {
      throw new Error("Server configuration is incomplete.");
    }

    if (!verifySignature(body, secret)) {
      return res.status(401).json({
        success: false,
        message: "Invalid notification signature."
      });
    }

    const {
      order_id,
      gross_amount,
      transaction_id,
      transaction_status,
      fraud_status,
      payment_type
    } = body;

    const amount = Number(gross_amount);

    if (
      !Number.isSafeInteger(amount) ||
      amount !== PRODUCT_PRICE
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid payment amount."
      });
    }

    const newStatus = getPaymentStatus(
      transaction_status,
      fraud_status
    );

    if (!newStatus) {
      return res.status(200).json({
        success: true,
        message: "Notification status ignored."
      });
    }

    if (!transaction_id) {
      return res.status(400).json({
        success: false,
        message: "Missing transaction ID."
      });
    }

    const sql = neon(databaseUrl);
    const payload = JSON.stringify(body);

    const result = await sql`
      WITH changed AS (
        UPDATE orders
        SET
          payment_status = ${newStatus},
          paid_at = CASE
            WHEN ${newStatus} = 'paid'
            THEN COALESCE(paid_at, NOW())
            ELSE paid_at
          END,
          updated_at = NOW()
        WHERE order_id = ${order_id}
          AND amount = ${PRODUCT_PRICE}
          AND payment_status <> 'paid'
          AND payment_status IS DISTINCT FROM ${newStatus}
        RETURNING order_id, amount, payment_status
      ),

      logged AS (
        INSERT INTO payments (
          order_id,
          transaction_id,
          payment_type,
          transaction_status,
          fraud_status,
          gross_amount,
          signature_verified,
          notification_payload
        )
        SELECT
          order_id,
          ${transaction_id},
          ${payment_type || null},
          ${transaction_status},
          ${fraud_status || null},
          amount,
          TRUE,
          ${payload}::jsonb
        FROM changed
        ON CONFLICT (order_id, transaction_id)
        DO UPDATE SET
          transaction_status = EXCLUDED.transaction_status,
          fraud_status = EXCLUDED.fraud_status,
          signature_verified = TRUE,
          notification_payload = EXCLUDED.notification_payload,
          updated_at = NOW()
        RETURNING id
      ),

      counted AS (
        UPDATE sales_summary
        SET
          total_sales = total_sales + 1,
          total_revenue = total_revenue + ${PRODUCT_PRICE},
          updated_at = NOW()
        WHERE id = 1
          AND EXISTS (
            SELECT 1 FROM changed
            WHERE payment_status = 'paid'
          )
        RETURNING total_sales
      )

      SELECT
        (SELECT COUNT(*) FROM changed) AS updated_orders,
        (SELECT COUNT(*) FROM logged) AS logged_payments,
        (SELECT total_sales FROM counted) AS total_sales
    `;

    return res.status(200).json({
      success: true,
      message: "Notification processed.",
      updated: Number(result[0].updated_orders) > 0
    });

  } catch (error) {
    console.error(
      "Midtrans notification error:",
      error.message
    );

    return res.status(500).json({
      success: false,
      message: "Notification processing failed."
    });
  }
}
  
