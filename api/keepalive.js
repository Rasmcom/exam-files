// يمنع توقف مشروع Supabase المجاني (يتوقف بعد أسبوع بلا نشاط).
// يستدعيه Vercel Cron مرة يوميًا (انظر vercel.json)، ويُجري استعلامًا خفيفًا
// بمفتاح anon. سياسات RLS تمنع إرجاع أي بيانات، لكن الطلب يُحسب نشاطًا.

export default async function handler(_request, response) {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  const key = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY

  if (!url || !key) {
    response.status(500).json({ ok: false, error: 'Supabase environment variables are missing' })
    return
  }

  try {
    const result = await fetch(`${url.replace(/\/$/, '')}/rest/v1/academic_years?select=id&limit=1`, {
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
      },
    })
    response.status(result.ok ? 200 : 502).json({
      ok: result.ok,
      status: result.status,
      checkedAt: new Date().toISOString(),
    })
  } catch (error) {
    response.status(502).json({ ok: false, error: String(error) })
  }
}
