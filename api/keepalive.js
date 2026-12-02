// يمنع توقف مشروع Supabase المجاني (يتوقف بعد أسبوع بلا نشاط).
// يستدعيه Vercel Cron مرة يوميًا (انظر vercel.json)، ويُجري استعلامًا خفيفًا
// للقراءة فقط بمفتاح anon عبر الدالة resolve_portal_login_email (المسموحة لـ anon)
// ببريد وهمي، فتعيد null دون كشف أي بيانات، لكن الطلب يصل قاعدة البيانات ويُحسب نشاطًا.

export default async function handler(_request, response) {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  const key = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY

  if (!url || !key) {
    response.status(500).json({ ok: false, error: 'Supabase environment variables are missing' })
    return
  }

  try {
    // المفاتيح الجديدة (sb_publishable_...) تُرسل في apikey فقط؛ إرسالها كـ Bearer يعيد 401.
    // المفاتيح القديمة (JWT تبدأ بـ eyJ) تقبل الطريقتين.
    const headers = { apikey: key }
    if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`

    const result = await fetch(`${url.replace(/\/$/, '')}/rest/v1/rpc/resolve_portal_login_email`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_email: 'keepalive@invalid.local' }),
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
