
import { neon } from "@neondatabase/serverless";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });
  }

  try {
    const sql = neon(process.env.DATABASE_URL);

    const result = await sql`
      SELECT
        NOW() AS server_time,
        current_database() AS database_name
    `;

    return res.status(200).json({
      success: true,
      message: "CreatorGuide berhasil terhubung ke Neon!",
      database: result[0].database_name,
      server_time: result[0].server_time
    });

  } catch (error) {
    console.error("Database connection error:", error.message);

    return res.status(500).json({
      success: false,
      message: "Koneksi database gagal."
    });
  }
}
