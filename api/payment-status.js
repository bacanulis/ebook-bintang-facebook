
import { neon } from "@neondatabase/serverless";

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

    const sql = neon(process.env.DATABASE_URL);

    const result = await sql`
      SELECT
        order_id,
        payment_status,
        amount,
        currency,
        paid_at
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

    return res.status(200).json({
      success: true,
      order_id: order.order_id,
      payment_status: order.payment_status,
      amount: Number(order.amount),
      currency: order.currency,
      paid_at: order.paid_at
    });

  } catch (error) {
    console.error("Payment status error:", error.message);

    return res.status(500).json({
      success: false,
      message: "Gagal memeriksa status pembayaran."
    });
  }
}
