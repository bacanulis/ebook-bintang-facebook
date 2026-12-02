
import { neon } from "@neondatabase/serverless";
import { createHash, timingSafeEqual } from "node:crypto";
import nodemailer from "nodemailer";

const CURRENT_PRODUCT_PRICE = 79000;
const VALID_PRODUCT_PRICES = [49000, CURRENT_PRODUCT_PRICE];
const SITE_URL = "https://creatorguide.fun";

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
    .update(order_id + status_code + gross_amount + secret)
    .digest("hex");

  if (!/^[a-f0-9]{128}$/i.test(signature_key)) {
    return false;
  }

  return timingSafeEqual(
    Buffer.from(expected, "hex"),
    Buffer.from(signature_key, "hex")
  );
}

function getPaymentStatus(transactionStatus, fraudStatus, statusCode) {
  // Hanya status pembayaran sukses dengan status_code 200 yang boleh
  // mengubah pesanan menjadi paid.
  if (
    String(statusCode) === "200" &&
    (
      transactionStatus === "settlement" ||
      (
        transactionStatus === "capture" &&
        fraudStatus === "accept"
      )
    )
  ) {
    return "paid";
  }

  // Status non-lunas tetap dipetakan sesuai status transaksi Midtrans.
  if (transactionStatus === "pending") return "pending";
  if (transactionStatus === "deny") return "failed";
  if (transactionStatus === "expire") return "expired";
  if (transactionStatus === "cancel") return "cancelled";

  // Contohnya capture dengan fraud_status challenge: jangan dianggap lunas.
  return null;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[character]);
}

async function sendBuyerEmail(sql, orderId) {
  const smtpHost = process.env.SMTP_HOST;
  const smtpPort = Number(process.env.SMTP_PORT || 465);
  const smtpUser = process.env.SMTP_USER;
  const smtpPass = process.env.SMTP_PASS;

  if (!smtpHost || !smtpUser || !smtpPass) {
    throw new Error("SMTP configuration is incomplete.");
  }

  const transporter = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: smtpPort === 465,
    auth: {
      user: smtpUser,
      pass: smtpPass
    }
  });

  // Ambil satu email yang belum berhasil dikirim.
  // Status sending mencegah dua webhook mengirim email bersamaan.
  const claimed = await sql`
    UPDATE email_outbox
    SET
      email_status = 'sending',
      attempts = attempts + 1,
      updated_at = NOW()
    WHERE id = (
      SELECT id
      FROM email_outbox
      WHERE order_id = ${orderId}
        AND email_status IN ('pending', 'failed')
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, order_id, recipient_email
  `;

  if (claimed.length === 0) {
    return {
      sent: false,
      message: "Tidak ada email yang perlu dikirim."
    };
  }

  const email = claimed[0];
  const safeOrderId = escapeHtml(email.order_id);
  const orderDetails = await sql`SELECT amount FROM orders WHERE order_id = ${orderId} LIMIT 1`;
  const formattedAmount = `Rp${Number(orderDetails[0]?.amount || 0).toLocaleString("id-ID")}`;

  const downloadPage =
    `${SITE_URL}/payment-finish.html?order_id=${encodeURIComponent(email.order_id)}`;

  try {
    await transporter.sendMail({
      from: `CreatorGuide <${smtpUser}>`,
      to: email.recipient_email,
      subject: "Pembayaran Berhasil - Ebook CreatorGuide",

      text: [
        "Halo!",
        "",
        "Terima kasih telah membeli ebook CreatorGuide.",
        "Pembayaran Anda telah berhasil diverifikasi.",
        "",
        `Nomor pesanan: ${email.order_id}`,
        `Total pembayaran: ${formattedAmount}`,
        "",
        "Akses dan download ebook melalui tautan berikut:",
        downloadPage,
        "",
        "Salam,",
        "Tim CreatorGuide"
      ].join("\n"),

      html: `
        <!DOCTYPE html>
        <html lang="id">
        <head>
          <meta charset="UTF-8">
          <meta name="viewport" content="width=device-width, initial-scale=1">
        </head>
        <body style="margin:0;padding:25px;background:#f2f5fa;font-family:Arial,sans-serif;color:#17233b;">
          <div style="max-width:560px;margin:20px auto;background:#ffffff;border-radius:16px;overflow:hidden;">
            <div style="padding:28px;text-align:center;background:#07152f;">
              <h2 style="margin:0;color:#f5c451;letter-spacing:2px;">CREATORGUIDE</h2>
            </div>

            <div style="padding:30px;">
              <h2 style="color:#14804a;">Pembayaran Berhasil!</h2>

              <p>Halo,</p>

              <p>
                Terima kasih telah membeli ebook CreatorGuide.
                Pembayaran Anda telah berhasil diverifikasi.
              </p>

              <div style="padding:16px;background:#f2f5fa;border-radius:10px;line-height:1.8;">
                <strong>Nomor pesanan:</strong><br>
                ${safeOrderId}<br><br>
                <strong>Total pembayaran:</strong><br>
                ${formattedAmount}
              </div>

              <p style="margin-top:25px;">
                Ebook Anda sudah siap diakses. Klik tombol berikut:
              </p>

              <div style="text-align:center;margin:30px 0;">
                <a
                  href="${downloadPage}"
                  style="display:inline-block;padding:15px 28px;background:#f5c451;color:#07152f;text-decoration:none;font-weight:bold;border-radius:30px;"
                >
                  AKSES & DOWNLOAD EBOOK
                </a>
              </div>

              <p style="font-size:13px;color:#64748b;line-height:1.7;">
                Jika tombol tidak berfungsi, salin tautan berikut ke browser:<br>
                <a href="${downloadPage}">${downloadPage}</a>
              </p>

              <p style="margin-top:28px;">
                Terima kasih telah mempercayai CreatorGuide.
              </p>

              <p><strong>Tim CreatorGuide</strong></p>
            </div>
          </div>
        </body>
        </html>
      `
    });

    await sql`
      UPDATE email_outbox
      SET
        email_status = 'sent',
        sent_at = NOW(),
        last_error = NULL,
        updated_at = NOW()
      WHERE id = ${email.id}
    `;

    return {
      sent: true,
      message: "Email berhasil dikirim."
    };

  } catch (error) {
    await sql`
      UPDATE email_outbox
      SET
        email_status = 'failed',
        last_error = ${String(error.message || "Email sending failed.").slice(0, 2000)},
        updated_at = NOW()
      WHERE id = ${email.id}
    `;

    throw error;
  }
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
      !VALID_PRODUCT_PRICES.includes(amount)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid payment amount."
      });
    }

    if (!/^CG-[a-zA-Z0-9-]+$/.test(String(order_id || ""))) {
      return res.status(400).json({
        success: false,
        message: "Invalid order ID."
      });
    }

    const newStatus = getPaymentStatus(
      transaction_status,
      fraud_status,
      body.status_code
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

    // Perbarui pesanan, catat pembayaran, hitung penjualan,
    // dan masukkan email ke antrean hanya saat status baru paid.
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
          AND amount = ${amount}
          AND payment_status <> 'paid'
          AND payment_status IS DISTINCT FROM ${newStatus}
        RETURNING
          order_id,
          amount,
          payment_status,
          customer_email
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
          total_revenue = total_revenue + ${amount},
          updated_at = NOW()
        WHERE id = 1
          AND EXISTS (
            SELECT 1
            FROM changed
            WHERE payment_status = 'paid'
          )
        RETURNING total_sales
      ),

      queued AS (
        INSERT INTO email_outbox (
          order_id,
          recipient_email,
          email_subject,
          email_status
        )
        SELECT
          order_id,
          customer_email,
          'Pembayaran Berhasil - Ebook CreatorGuide',
          'pending'
        FROM changed
        WHERE payment_status = 'paid'
          AND customer_email IS NOT NULL
          AND customer_email <> ''
        ON CONFLICT (order_id) DO NOTHING
        RETURNING id
      )

      SELECT
        (SELECT COUNT(*) FROM changed) AS updated_orders,
        (SELECT COUNT(*) FROM logged) AS logged_payments,
        (SELECT total_sales FROM counted) AS total_sales,
        (SELECT COUNT(*) FROM queued) AS queued_emails
    `;

    // Coba kirim email untuk pesanan ini.
    // Jika gagal, status failed disimpan agar bisa dicoba ulang.
    let emailResult = {
      sent: false,
      message: "Email tidak dikirim."
    };

    try {
      emailResult = await sendBuyerEmail(sql, order_id);
    } catch (emailError) {
      console.error("CREATORGUIDE EMAIL ERROR:", emailError.message);
    }

    return res.status(200).json({
      success: true,
      message: "Notification processed.",
      updated: Number(result[0].updated_orders) > 0,
      email_sent: emailResult.sent,
      email_message: emailResult.message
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
