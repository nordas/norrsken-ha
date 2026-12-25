// Min Lynk: hämtar bilens diagnos från Lynks dataportal. Körs i appen Scriptable på hemmets wifi.
// Du loggar in på Lynks egen sida. Skriptet läser inte lösenordet och sparar varken inloggning eller data.
const base = "http://homeassistant.local:8420"  // Min Lynks adress
const portal = "https://data.lynkco.biz"
const name = "Min Lynk diagnos"
const parts = { dtcs: "Felkoder", parameters: "Bilens värden", hardwares: "Uppdateringar" }
const wait = ms => new Promise(r => Timer.schedule(ms, false, r))
const alert = async (text, ...buttons) => {
  const a = new Alert()
  a.title = "Min Lynk"
  a.message = text
  for (const b of buttons.length ? buttons : ["OK"]) a.addAction(b)
  return await a.present()
}

// Knappen i Min Lynk startar skriptet med det här namnet, så det lägger sig självt på rätt plats
function install() {
  const target = module.filename.replace(/[^/]+$/, name + ".js")
  if (module.filename === target) return false
  const fm = module.filename.includes("Mobile Documents") ? FileManager.iCloud() : FileManager.local()
  fm.writeString(target, fm.readString(module.filename))
  return true
}

async function pass() {
  if (args.queryParameters.ticket) return { "X-Ticket": args.queryParameters.ticket }
  const first = install() ? "Skriptet är på plats. " : ""
  if (await alert(first + "Gå tillbaka till Min Lynk och tryck på Hämta från Lynk.", "OK", "Skriv appkoden i stället") === 0) return null
  const a = new Alert()
  a.title = "Min Lynk"
  a.message = "Skriv appkoden till Min Lynk"
  a.addSecureTextField("Appkod", "")
  a.addAction("Fortsätt")
  await a.present()
  return { "X-App-Key": a.textFieldValue(0).trim() }
}

const web = new WebView()
// Kör koden inne på portalens sida och väntar på svaret. Byter sidan under tiden kommer inget svar.
async function inside(code, ms) {
  const late = wait(ms).then(() => { throw new Error("Lynks sida svarade inte.") })
  late.catch(() => {})
  if (await Promise.race([web.evaluateJavaScript("location.origin"), late]) !== portal) return { away: true }
  const run = web.evaluateJavaScript("(async()=>{" + code + "})().then(x=>completion(JSON.stringify(x)),e=>completion(JSON.stringify({error:String(e.message||e)})));null", true)
  return JSON.parse(await Promise.race([run, late]))
}
const lynk = path => `const s=await(await fetch("/api/auth/session/")).json();
if(!s||!s.accessToken)return{out:true};
const c=await(await fetch("/api/config/")).json();
const r=await fetch(c.DATAACT_API_BASE_URL+"/"+${JSON.stringify(path)},{headers:{Authorization:"Bearer "+s.accessToken}});
if(r.status===401)return{out:true};
if(!r.ok)return{error:"Lynk svarade "+r.status+"."};
return{data:await r.json()}`
const signIn = `const c=await(await fetch("/api/auth/csrf/")).json(),f=document.createElement("form");
f.method="POST";f.action="/api/auth/signin/azure-ad-b2c/";
for(const[k,v]of Object.entries({csrfToken:c.csrfToken,callbackUrl:location.origin+"/en/"})){const i=document.createElement("input");i.type="hidden";i.name=k;i.value=v;f.append(i)}
document.body.append(f);setTimeout(()=>f.submit(),50);return{}`
const show = text => inside(`const d=document.createElement("div");d.textContent=${JSON.stringify(text)};
d.style.cssText="position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:32px;text-align:center;font:600 20px/1.5 -apple-system,sans-serif;background:#0b1a33;color:#fff";
document.body.append(d);return{}`, 5000).catch(() => {})

// Bilarna på kontot, eller null så länge du inte är inloggad
async function cars() {
  let got
  try { got = await inside(lynk("api/v1/vehicles"), 20000) } catch (e) { return null }
  if (got.error) throw new Error(got.error)
  return got.data ? (got.data.content || []).map(c => c.vin) : null
}

async function send(vin, headers) {
  const ok = [], bad = []
  for (const part of Object.keys(parts)) {
    try {
      const got = await inside(lynk(`api/v1/vehicles/${encodeURIComponent(vin)}/diagnostics/${part}`), 60000)
      if (!got.data) throw new Error(got.error || "Inloggningen gick ut.")
      const r = new Request(base + "/api/diagnos")
      r.method = "POST"
      r.headers = { ...headers, "Content-Type": "application/json" }
      r.body = JSON.stringify(got.data)
      const answer = await r.loadJSON()
      if (answer.error) throw new Error(answer.error === "fel appkod" ? "Min Lynk släppte inte in skriptet. Öppna Bilens diagnos på nytt och försök igen." : answer.error)
      ok.push(parts[part])
    } catch (e) {
      bad.push(parts[part] + ": " + (e.message || e))
    }
  }
  return [ok.length ? "Hämtat: " + ok.join(", ") + "." : "", ...bad].filter(Boolean).join("\n")
}

async function main() {
  const headers = await pass()
  if (!headers) return
  const ping = new Request(base + "/manifest.webmanifest")
  ping.timeoutInterval = 8
  try { await ping.loadString() } catch (e) { throw new Error("Når inte Min Lynk. Kör skriptet hemma på wifi.") }
  await web.loadURL(portal + "/en/")
  let list = await cars(), open = false, closed = null
  if (!list) {
    await inside(signIn, 20000)
    for (let i = 0; i < 3 && !list; i++) {  // är du redan inloggad hos Lynk går det av sig självt
      await wait(1500)
      list = await cars()
    }
  }
  if (!list) {
    open = true
    closed = web.present(true).then(() => { open = false })
    while (open && !list) {
      await wait(1500)
      list = await cars()
    }
    if (!list) list = await cars()
    if (!list) throw new Error("Inloggningen blev inte klar.")
    if (open) await show("Inloggad. Hämtar bilens diagnos …")
  }
  let text
  try {
    if (!list.length) throw new Error("Lynk visar ingen bil på ditt konto.")
    const vin = list.length === 1 ? list[0] : list[await alert("Vilken bil?", ...list)]
    text = await send(vin, headers)
  } catch (e) {
    text = "Det gick inte: " + (e.message || e)
  }
  if (open) {
    await show(text + " Tryck på krysset och gå tillbaka till Min Lynk.")
    await closed
  } else {
    await alert(text + "\nGå tillbaka till Min Lynk.")
  }
}

try {
  await main()
} catch (e) {
  await alert("Det gick inte: " + (e.message || e))
}
Script.complete()
