
import { neon } from "@neondatabase/serverless";
import { randomBytes } from "node:crypto";

const PRODUCT_NAME = "CreatorGuide Ebook";
const PRODUCT_PRICE = 49000;

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });
  }

  try {
    const {
      customer_name,
      customer_email,
      customer_phone
    } = req.body || {};

    if (
      typeof customer_name !== "string" ||
      typeof customer_email !== "string" ||
      typeof customer_phone !== "string" ||
      !customer_name.trim() ||
      !customer_email.trim() ||
      !customer_phone.trim()
    ) {
      return res.status(400).json({
        success: false,
        message: "Nama, email, dan nomor HP wajib diisi."
      });
    }

    const name = customer_name.trim().slice(0, 150);
    const email = customer_email.trim().toLowerCase().slice(0, 255);
    const phone = customer_phone.trim().slice(0, 30);

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({
        success: false,
        message: "Format email tidak valid."
      });
    }

    const serverKey = process.env.MIDTRANS_SERVER_KEY;
    const databaseUrl = process.env.DATABASE_URL;

    if (!serverKey || !databaseUrl) {
      throw new Error("Server configuration is incomplete.");
    }

    const sql = neon(databaseUrl);

    const orderId =
      "CG-" + Date.now() + "-" +
      randomBytes(4).toString("hex");

    // Simpan pesanan sebelum meminta transaksi ke Midtrans.
    await sql`
      INSERT INTO orders (
        order_id,
        customer_name,
        customer_email,
        customer_phone,
        product_name,
        amount,
        currency,
        payment_status
      )
      VALUES (
        ${orderId},
        ${name},
        ${email},
        ${phone},
        ${PRODUCT_NAME},
        ${PRODUCT_PRICE},
        'IDR',
        'pending'
      )
    `;

    const isProduction =
      process.env.MIDTRANS_IS_PRODUCTION === "true";

    const midtransUrl = isProduction
      ? "https://app.midtrans.com/snap/v1/transactions"
      : "https://app.sandbox.midtrans.com/snap/v1/transactions";

    const authorization =
      Buffer.from(serverKey + ":").toString("base64");

    const midtransResponse = await fetch(midtransUrl, {
      method: "POST",
      headers: {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "Authorization": "Basic " + authorization
      },
      body: JSON.stringify({
        transaction_details: {
          order_id: orderId,
          gross_amount: PRODUCT_PRICE
        },
        item_details: [
          {
            id: "CREATORGUIDE",
            price: PRODUCT_PRICE,
            quantity: 1,
            name: PRODUCT_NAME
          }
        ],
        customer_details: {
          first_name: name,
          email: email,
          phone: phone
        }
      })
    });

    const result = await midtransResponse.json();

    if (!midtransResponse.ok || !result.token) {
      await sql`
        UPDATE orders
        SET payment_status = 'failed',
            updated_at = NOW()
        WHERE order_id = ${orderId}
      `;

      console.error("Midtrans error:", result);

      return res.status(502).json({
        success: false,
        message: "Gagal membuat transaksi pembayaran."
      });
    }

    return res.status(200).json({
      success: true,
      order_id: orderId,
      token: result.token,
      redirect_url: result.redirect_url,
      amount: PRODUCT_PRICE
    });

  } catch (error) {
    console.error("Create transaction error:", error.message);

    return res.status(500).json({
      success: false,
      message: "Terjadi kesalahan pada server."
    });
  }
        }
