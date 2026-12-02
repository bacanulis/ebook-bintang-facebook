import { neon } from "@neondatabase/serverless";
import { randomBytes } from "node:crypto";

const PRODUCT_NAME = "CreatorGuide Ebook";
const PRODUCT_PRICE = 79000;
const SITE_URL = "https://creatorguide.fun";

function normalizePhone(value) {
  let phone = String(value || "").trim().replace(/[\s()-]/g, "");
  if (phone.startsWith("0")) phone = "+62" + phone.slice(1);
  else if (phone.startsWith("62")) phone = "+" + phone;
  else if (phone.startsWith("8")) phone = "+62" + phone;
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) return null;
  return phone;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, message: "Method not allowed" });
  }

  try {
    const { customer_name, customer_email, customer_phone } = req.body || {};
    if (
      typeof customer_name !== "string" ||
      typeof customer_email !== "string" ||
      typeof customer_phone !== "string" ||
      !customer_name.trim() || !customer_email.trim() || !customer_phone.trim()
    ) {
      return res.status(400).json({
        success: false,
        message: "Nama, email, dan nomor HP wajib diisi."
      });
    }

    const name = customer_name.trim().slice(0, 120);
    const email = customer_email.trim().toLowerCase().slice(0, 255);
    const phone = customer_phone.trim().slice(0, 30);
    const fintarPhone = normalizePhone(phone);

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: "Format email tidak valid." });
    }
    if (!fintarPhone) {
      return res.status(400).json({
        success: false,
        message: "Format nomor HP tidak valid. Gunakan nomor Indonesia yang aktif."
      });
    }

    const apiKey = process.env.FINTAR_API_KEY;
    const databaseUrl = process.env.DATABASE_URL;
    if (!apiKey || !databaseUrl) {
      console.error("Fintar configuration incomplete.");
      return res.status(500).json({ success: false, message: "Konfigurasi pembayaran belum lengkap." });
    }

    const sql = neon(databaseUrl);
    const orderId = "CG-" + Date.now() + "-" + randomBytes(4).toString("hex");

    await sql`
      INSERT INTO orders (
        order_id, customer_name, customer_email, customer_phone,
        product_name, amount, currency, payment_status
      ) VALUES (
        ${orderId}, ${name}, ${email}, ${phone},
        ${PRODUCT_NAME}, ${PRODUCT_PRICE}, 'IDR', 'pending'
      )
    `;

    const finishUrl = `${SITE_URL}/payment-finish.html?order_id=${encodeURIComponent(orderId)}`;
    const payload = {
      amount: PRODUCT_PRICE,
      description: "Ebook CreatorGuide - Panduan Kreator Facebook",
      external_id: orderId,
      merchant_ref: orderId,
      customer: { name, email, phone: fintarPhone },
      order_items: [{ name: PRODUCT_NAME, price: PRODUCT_PRICE, quantity: 1 }],
      checkout: { steps: ["payment_method", "payment"] },
      return_url: finishUrl,
      send_receipt: false,
      expires_in_minutes: 60
    };

    const fintarResponse = await fetch("https://api.fintar.id/v1/transactions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "Idempotency-Key": orderId
      },
      body: JSON.stringify(payload)
    });

    const result = await fintarResponse.json().catch(() => ({}));
    if (!fintarResponse.ok || !result.checkout_url) {
      await sql`
        UPDATE orders SET payment_status = 'failed', updated_at = NOW()
        WHERE order_id = ${orderId} AND payment_status = 'pending'
      `;
      console.error("Fintar create error:", fintarResponse.status, result?.error || result?.message || "Unknown error");
      return res.status(502).json({
        success: false,
        message: result?.message || result?.error?.message || "Fintar belum dapat membuat pembayaran. Silakan coba lagi."
      });
    }

    return res.status(200).json({
      success: true,
      order_id: orderId,
      checkout_url: result.checkout_url,
      amount: PRODUCT_PRICE
    });
  } catch (error) {
    console.error("Fintar create transaction error:", error.message);
    return res.status(500).json({ success: false, message: "Terjadi kesalahan pada server." });
  }
}
