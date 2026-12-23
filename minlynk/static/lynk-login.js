// Min Lynk: logga in hos Lynk på iPhone. Körs i appen Scriptable på hemmets wifi.
// Lösenord och SMS-kod skrivs på Lynks egen sida. Skriptet sparar inget.
const base = "http://homeassistant.local:8420"  // Min Lynks adress
const say = async t => { const a = new Alert(); a.title = "Min Lynk"; a.message = t; a.addAction("OK"); await a.present() }
const ask = new Alert()
ask.title = "Min Lynk"
ask.message = "Skriv appkoden till Min Lynk"
ask.addSecureTextField("Appkod", "")
ask.addAction("Fortsätt")
await ask.present()
const key = ask.textFieldValue(0).trim()
const call = async (path, body) => {
  const r = new Request(base + path)
  r.method = "POST"
  r.headers = { "X-App-Key": key, "Content-Type": "application/json" }
  r.body = JSON.stringify(body)
  return await r.loadJSON()
}
try {
  const start = await call("/api/login/start", {})
  if (!start.url) throw new Error(start.error)
  let got = null
  const web = new WebView()
  web.shouldAllowRequest = r => {
    if (!r.url.toLowerCase().startsWith("msauth:")) return true
    got = r.url
    return false
  }
  // är du redan inloggad kommer svaret direkt, och då avbryts laddningen
  try { await web.loadURL(start.url) } catch (e) { if (!got) throw e }
  if (!got) await web.present(true)
  if (!got) throw new Error("Inloggningen blev inte klar.")
  const end = await call("/api/login/finish", { url: got })
  await say(end.ok ? "Klart! Du är inloggad. Öppna Min Lynk." : end.error)
} catch (e) {
  await say("Det gick inte: " + (e.message || e))
}
Script.complete()
