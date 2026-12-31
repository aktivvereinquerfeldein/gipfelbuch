/* Gipfelbuch – Zwischenspeicher am Gerät.
   App: immer zuerst aus dem Netz (Updates kommen sofort), ohne Netz aus dem Speicher.
   Karten-Kacheln, Höhenmodell, Schriften: einmal geladen → aus dem Speicher.
   Wikipedia/Fotos-Suche/Ortssuche: sofort aus dem Speicher, im Hintergrund aktualisieren. */
const SHELL="gb-shell-v2", TILES="gb-tiles-v1", API="gb-api-v1";
const LIMIT={[TILES]:6000,[API]:1500,[SHELL]:60};
self.addEventListener("install",e=>{ self.skipWaiting(); e.waitUntil(caches.open(SHELL).then(c=>c.addAll(["./","./manifest.webmanifest","./icon-192.png"])).catch(()=>{})); });
self.addEventListener("activate",e=>{ e.waitUntil((async()=>{ const keep=[SHELL,TILES,API]; for(const k of await caches.keys()) if(!keep.includes(k)) await caches.delete(k); await self.clients.claim(); })()); });
const trimT={};
function trimSoon(name){ clearTimeout(trimT[name]); trimT[name]=setTimeout(async()=>{ const c=await caches.open(name); const keys=await c.keys(); const max=LIMIT[name]||1000; for(const k of keys.slice(0,Math.max(0,keys.length-max))) await c.delete(k); },8000); }
async function cacheFirst(req,name){ const c=await caches.open(name); const hit=await c.match(req); if(hit){ if(Math.random()<0.05) c.put(req,hit.clone()).catch(()=>{}); return hit; } /* v2125: oft genutzte Einträge ab und zu auffrischen, damit das Aufräumen eher selten genutzte löscht */ const r=await fetch(req); if(r.ok&&!(r.status===204&&/\/relief1m\//.test(req.url))){ c.put(req,r.clone()).catch(()=>{}); trimSoon(name); } return r; } // v2038: leere Relief-1m-Antworten nicht merken (das Gebiet wächst)
async function staleWhileRevalidate(req,name){ const c=await caches.open(name); const hit=await c.match(req); const net=fetch(req).then(r=>{ if(r.ok){ c.put(req,r.clone()).catch(()=>{}); trimSoon(name); } return r; }).catch(()=>hit||Response.error()); return hit||net; }
// v2125: App-Seite nur einmal merken (ohne ?tour=… usw.) und bei Serverstörungen (5xx) die gespeicherte Kopie zeigen
async function networkFirst(req,name){ const c=await caches.open(name); const u=new URL(req.url); const key=u.origin+u.pathname;
  try{ const r=await fetch(req); if(r.ok){ c.put(key,r.clone()).catch(()=>{}); return r; } if(r.status>=500){ const hit=await c.match(key)||await c.match(req,{ignoreSearch:true}); if(hit) return hit; } return r; }
  catch(e){ const hit=await c.match(key)||await c.match(req,{ignoreSearch:true}); if(hit) return hit; throw e; } }
self.addEventListener("fetch",e=>{
  const req=e.request; if(req.method!=="GET") return;
  const u=new URL(req.url), hp=u.hostname+u.pathname;
  if(/\/dem\/\d+\/\d+\/\d+\.png$/.test(u.pathname)||/\/dem\/mh\/\d+\/\d+\/\d+\.webp$/.test(u.pathname)){ e.respondWith(cacheFirst(req,TILES)); return; } // Höhenmodell vom eigenen Server
  if(/\/karte\/(tiles|hang|hoehenlinien|wege|fels|relief|relief1m|reliefw|land|landwelt|hg)\/\d+\/\d+\/\d+\.(pbf|png|webp)$/.test(u.pathname)||/\/fonts\/[^/]+\/\d+-\d+\.pbf$/.test(u.pathname)){ e.respondWith(cacheFirst(req,TILES)); return; } // eigener Kartenserver (Grundkarte mit Version in der Adresse)
  if(/\/karte\/(status|zellen\/|touren\/|runden\/|tiles\.json|abdeckung\.json)/.test(u.pathname)) return; // Status, Zellen (in der App gespeichert) und TileJSON immer live
  if(u.origin===location.origin&&/^\/(api\/|status|overpass)/.test(u.pathname)) return; // Vermittler immer live
  if(u.origin===location.origin&&/\/gipfel\/index\.json$/.test(u.pathname)) return; // Gipfel-Verzeichnis immer live
  if(u.origin===location.origin&&/\/gipfel\/[\w-]+\.json$/.test(u.pathname)){ e.respondWith(cacheFirst(req,TILES)); return; } // Gipfel-Felder (Stand in der Adresse)
  if(u.origin===location.origin&&/\/orte\/[\w-]+\.json$/.test(u.pathname)){ e.respondWith(cacheFirst(req,TILES)); return; } // v2002: Städte-Liste (Stand in der Adresse)
  if(u.origin===location.origin){ e.respondWith(req.mode==="navigate"||/\/$|\.html$/.test(u.pathname)?networkFirst(req,SHELL):staleWhileRevalidate(req,SHELL)); return; }
  if(/\.(pbf|mvt|png|jpe?g|webp)$/i.test(u.pathname)&&/openfreemap\.org|opentopomap\.org|basemap\.at|elevation-tiles-prod|arcgisonline\.com|mapillary\.com|fonts\.openmaptiles\.org/.test(hp)){ e.respondWith(cacheFirst(req,TILES)); return; }
  if(/fonts\.openmaptiles\.org|unpkg\.com|cdn\.jsdelivr\.net|fonts\.gstatic\.com/.test(u.hostname)){ e.respondWith(cacheFirst(req,SHELL)); return; }
  if(/openfreemap\.org|fonts\.googleapis\.com/.test(u.hostname)){ e.respondWith(staleWhileRevalidate(req,SHELL)); return; }
  if(/wikipedia\.org|wikidata\.org|commons\.wikimedia\.org|photon\.komoot\.io|api\.panoramax\.xyz/.test(u.hostname)){ e.respondWith(staleWhileRevalidate(req,API)); return; }
});
