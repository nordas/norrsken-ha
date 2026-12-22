// Min Lynk: logga in hos Lynk på iPhone. Körs i appen Scriptable.
// Lösenord och SMS-kod skrivs på Lynks egen sida. Skriptet sparar inget.
const say = async t => { const a = new Alert(); a.title = "Min Lynk"; a.message = t; a.addAction("OK"); await a.present() }
const link = (Pasteboard.paste() || "").trim()
if (!link.startsWith("https://login.lynkco.com/")) {
  await say("Kopiera först länken från Min Lynk och kör sedan skriptet igen.")
} else {
  let done = false
  const web = new WebView()
  web.shouldAllowRequest = r => {
    if (!r.url.toLowerCase().startsWith("msauth:")) return true
    Pasteboard.copy(r.url)
    done = true
    return false
  }
  await web.loadURL(link)
  await web.present(true)
  await say(done ? "Klart! Gå tillbaka till Min Lynk, klistra in i rutan och tryck på Logga in."
                 : "Inloggningen blev inte klar. Hämta en ny länk i Min Lynk och försök igen.")
}
Script.complete()
