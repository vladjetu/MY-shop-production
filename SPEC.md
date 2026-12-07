# SPEC — Výrobná aplikácia pre eshop MERCHYOU.shop (interný názov: „MY shop production")

Aktuálna verzia: **v1.1**

## 1. Cieľ

Webová aplikácia pre tím výroby (tlač textilu). Nahrádza dnešný pomalý proces
(Shopify admin → Zakeke portál → download veľkého ZIPu → hľadanie súborov).

Výroba potrebuje:

1. Rýchly zoznam nevybavených (unfulfilled) objednávok.
2. Detail objednávky s náhľadmi všetkých dizajnov priamo na obrazovke.
3. Download jednotlivých tlačových súborov po jednom (per dizajn, per strana),
   vo variante pre DTG aj DTF — bez sťahovania celého ZIPu.

**Mobile-first.** Primárne použitie na telefóne/tablete pri stroji, plne
responzívne aj pre desktop. Jazyk UI: slovenčina.

## 2. Architektúra a tech stack

- **Hosting:** Vercel (free tier). Frontend + serverless funkcie v jednom repe.
- **Frontend:** jednoduchá SPA alebo Next.js (odporúčané Next.js App Router —
  Vercel native). Bez zbytočných knižníc, čistý svetlý dizajn.
- **Backend:** Vercel serverless funkcie (Node.js). VŠETKY volania na Shopify
  a Zakeke idú výhradne cez ne. API kľúče nikdy nesmú byť vo frontende.
- **Download endpointy (`/api/download`):** DTG sa streamuje priamo (bez
  bufferovania), DTF sa orezáva cez `sharp` (potrebuje celý súbor v pamäti —
  na obrázok 4600×5800 px to je rádovo desiatky MB). Nastavené
  `export const maxDuration = 60`. Vercel Hobby plán (Fluid Compute) má
  defaultne aj maximálne 300 s na funkciu, čo je viac než dosť.
  Zvažovali sme presmerovanie DTG priamo na Zakeke CDN (úplne by obišlo
  našu funkciu, nulové riziko limitu veľkosti odpovede) — zamietnuté, lebo
  Zakeke CDN (Cloudflare R2) ignoruje `response-content-disposition`
  parameter, takže by sme prišli o čitateľný názov súboru podľa §4.3.
  DTG preto zostáva streamovaný cez našu funkciu.
- **Výkon:** server-side in-memory cache (`lib/cache.ts`, TTL ~3 min) na
  výsledky Zakeke Orders API a mockup preview dopytov (kľúč: číslo
  objednávky, resp. stránka `/v2/orders` pre zdieľanie medzi objednávkami).
  Homepage po zistení, ktoré objednávky majú potlač, spustí na pozadí
  (zámerne bez `await` — pozri komentár v `app/(app)/page.tsx`) prefetch
  detailu každej z nich, aby bol neskorší klik na detail rýchly z teplej
  cache. Detail objednávky používa React Suspense: hlavička (Shopify dáta)
  sa vykreslí hneď, sekcia dizajnov (Zakeke, pomalšia) sa strimuje s
  skeleton fallbackom, kým sa nedotiahne — overené, že Next.js skutočne
  posiela chunked odpoveď a nie hotovú stránku naraz.
- **Shopify autentifikácia:** appka je vytvorená cez Shopify Dev Dashboard,
  preto nemá trvalý Admin API token. Server si server-to-server vymení
  `SHOPIFY_CLIENT_ID` + `SHOPIFY_CLIENT_SECRET` za dočasný access token
  (Client Credentials Grant, pozri
  https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/client-credentials-grant).
  Token sa cachuje v pamäti servera a pred expiráciou automaticky obnovuje.
- **Úložisko:** appka naďalej nemá vlastnú databázu pre stav výroby — jediný
  stav, ktorý appka sama zapisuje, sú Shopify order metafieldy (deadliny, §5,
  a od v1.2 aj stav „vytlačené", nižšie). Všetko ostatné sa číta live z API
  pri každom zobrazení. **Výnimka (v1.3):** Upstash Redis (pripojený cez Vercel
  Marketplace) **len** pre SAP snapshot — jeden kľúč `sap:snapshot:v1`, ktorý
  celý prepisuje SAP agent cez `POST /api/sap-sync`; appka ho len číta
  (§3.4, docs/SAP-INTEGRATION.md §9). Nič iné sa do Upstash neukladá.
- **Stav „vytlačené" (v1.2):** order metafield `custom.printed_items`, typ
  `json`, hodnota = pole stringov s kľúčmi položiek v tvare
  `"{SKU}::{DesignID}"` (napr. `"278448::102539159"`). SKU identifikuje kus
  textilu, Design ID je rozlišovač pre prípad rovnakého SKU vo viacerých
  položkách s rôznou grafikou — overené na 500 reálnych objednávkach zo
  Zakeke Orders API, že táto dvojica sa v rámci jednej objednávky nikdy
  neopakuje (na rozdiel od poradia položiek v poli, ktoré sa preto na
  identifikáciu nepoužíva). Zápis cez `POST /api/orders/{orderNumber}/printed`
  (chránené session cookie): prečíta aktuálny zoznam priamo zo Shopify (bez
  cache), pridá/odoberie kľúč, zapíše späť cez `metafieldsSet`. Toto je
  read-modify-write bez zámku — ak by dvaja ľudia naraz (v tej istej
  sekunde) prepli dve rôzne položky tej istej objednávky, jeden zápis môže
  prepísať druhý. Pre appku bez vlastného úložiska je to akceptované riziko
  (vzácny prípad, operátor si to všimne a klikne znova), nie chyba.
- **Poznámka výroba (v1.2):** order metafield `custom.production_note`, typ
  `multi_line_text_field` — voľný text, ktorý si výroba sama píše k
  objednávke (interné, nesúvisí so zákazníckou poznámkou z checkoutu, §4.2).
  **Výhradne interné pole, zákazník ho nikdy nevidí** — zapisuje sa len ako
  order metafield cez Admin API (`metafieldsSet`), nikdy do `order.note` ani
  `note_attributes`. Appka preň nevytvára žiadnu metafield definition, takže
  nemá (a nesmie dostať) `storefront`/`customer-account` prístup — bez
  explicitnej definície s takýmto prístupom je metafield automaticky
  viditeľný len v Admin API, nie cez Storefront API, Shop app ani e-mailové
  notifikácie zákazníkovi.
  Prázdny text sa nezapisuje ako prázdny reťazec (Shopify text metafieldy ho
  odmietajú), ale metafield sa rovno zmaže cez `metafieldsDelete` — chýbajúci
  metafield má rovnaký význam ako prázdna poznámka. Zápis cez
  `POST /api/orders/{orderNumber}/production-note` (chránené session cookie),
  s voliteľnou detekciou súbežnej editácie: klient posiela aj `expectedBaseline`
  (hodnotu, z ktorej vychádzal), server ju porovná s aktuálnou hodnotou na
  Shopify a pri nezhode vráti 409 namiesto tichého prepísania (appka nemá
  užívateľské účty, takže dvaja ľudia môžu editovať tú istú poznámku naraz;
  ide o kontrolu pred zápisom, nie o atomický zámok — úzke okno medzi
  kontrolou a zápisom teoreticky zostáva). Detaily UI (debounce, ukladanie pri
  odchode zo stránky) v §4.2.
- **Obrázky:** knižnica `sharp` na serverovú úpravu PNG (DTF orez).
- **Prístup:** jednoduché prihlásenie jedným zdieľaným heslom (env variable
  `APP_PASSWORD`), session cookie. Bez užívateľských účtov.

### Environment variables (Vercel → Settings → Environment Variables)

```
SHOPIFY_STORE_DOMAIN     # merchyoueshop.myshopify.com
SHOPIFY_CLIENT_ID        # Dev Dashboard app — Client Credentials Grant
SHOPIFY_CLIENT_SECRET    # Dev Dashboard app — Client Credentials Grant
ZAKEKE_CLIENT_ID
ZAKEKE_CLIENT_SECRET     # S2S OAuth token flow podľa Zakeke docs
APP_PASSWORD             # heslo do appky
APP_BASE_URL             # verejná URL appky, napr. https://my-shop-production.vercel.app
                         # (bez lomítka na konci) — používa ju /api/admin/register-webhook
SAP_SYNC_SECRET          # zdieľaný secret s SAP agentom (hlavička x-sap-sync-secret, §3.4)
KV_REST_API_URL          # Upstash Redis (SAP snapshot) — nastaví Vercel Marketplace
KV_REST_API_TOKEN        # Upstash Redis — token na zápis/čítanie
                         # (Marketplace pridá aj KV_REST_API_READ_ONLY_TOKEN, KV_URL,
                         # REDIS_URL — appka ich nepoužíva)
```

Lokálne v `.env.local` (vzor bez hodnôt: `.env.example`), nikdy v Gite.

## 3. Zdroje dát a ich role

### 3.1 Shopify Admin API — „logistika"

Zdroj pre: zoznam unfulfilled objednávok, dátum vytvorenia, zákazník, tagy,
dopravca, line itemy (názov produktu, variant/veľkosť/farba, **SKU**, quantity),
skladové metafieldy.

- Objednávky: `status=open, fulfillment_status=unfulfilled` (GraphQL Admin API).
  - Zoznam načítava **max. 100** objednávok (zoradené od najstaršej) jedným
    dotazom **bez stránkovania** — zámerné rozhodnutie, bežne ich je pod 100
    (cena dotazu ~220 bodov, ďaleko pod limitom 1000). Ak Shopify vráti
    `pageInfo.hasNextPage = true`, nad zoznamom sa zobrazí nenápadná poznámka,
    že sú zobrazené len najstaršie objednávky a novšie sa nenačítali.
- **Tagy (zobrazovať v zozname aj detaile):**
  - `SAP processed` (porovnávať bez ohľadu na veľkosť písmen) — objednávka
    prešla do SAP. Ak tag chýba, objednávku vizuálne odlíšiť (sivý riadok +
    badge „čaká na SAP") — synchronizácia beží 15–30 min, dlhšie chýbanie =
    možná chyba prenosu.
  - `zasilkovna_selected` — dopravca Packeta (+ pobočka v order metafields /
    additional details `PickupPointName`).
  - `zasilkovna_unselected` — zákazník mal na výber Packetu, ale pobočku
    nevybral → dopravca GLS, v UI označiť ako „GLS (nevybraná
    Packeta)", aby bolo jasné, že ide o iný prípad než bežné GLS.
  - Žiadny `zasilkovna_*` tag — dopravca GLS (bez poznámky).
- **Deadline:** appka pri každom line iteme informatívne zobrazí aktuálne
  hodnoty metafieldov variantu `custom.stock_merchyou` a `custom.stock_suppliers`
  (sklad MERCHYOU / sklad dodávateľa). Samotný termín dodania sa počíta a
  ukladá presne raz — pri vzniku objednávky (webhook) alebo pri jednorazovom
  backfille — a v zozname/detaile sa už len číta, nikdy neprepočítava pri
  zobrazení (pozri §5).
- **Skladové metafieldy a Zakeke klon produktu:** Zakeke pri personalizácii
  vytvorí v Shopify klon objednaného produktu (Product type `zakeke-design`)
  s rovnakým SKU ako originál, ale bez reálnej skladovej zásoby. Skladové
  metafieldy (`custom.stock_merchyou`, `custom.stock_suppliers`) sa preto
  musia čítať z **originálneho produktu** (Product type iný než
  `zakeke-design`), dohľadaného podľa SKU — nie priamo z variantu line itemu.
- **Sklad sa načítava len po jednotlivých objednávkach** (detail, webhook,
  backfill — každý pre jednu objednávku), nikdy pre celý zoznam naraz. Dotaz
  na varianty podľa SKU vracia max. 250 výsledkov a kvôli Zakeke klonom má
  jedno SKU viac variantov — pre celý zoznam (napr. 130 SKU) by sa výsledky
  potichu orezali. Zoznam sklad nezobrazuje, preto ho ani nenačítava.

### 3.2 Zakeke API — „dizajny a tlačové dáta"

Zdroj pre: zoznam dizajnov v objednávke, náhľady per strana, tlačové PNG per strana.

- **Autentifikácia:** `POST https://api.zakeke.com/token`, Basic auth
  (`client_id:client_secret`) + telo `grant_type=client_credentials&access_type=S2S`.
  Odpoveď má štandardné OAuth2 polia `access_token` + `expires_in` (dokumentácia
  na docs.zakeke.com nesprávne uvádza `access-token` s pomlčkou — v reálnej
  odpovedi je to `access_token`). Token sa cachuje a obnovuje rovnako ako
  Shopify token (§2).
- **Kľúčové zistenie z reálnych dát:** line item properties v Shopify
  (`_zakekeFileForSide*`) obsahujú len **nevyplnenú šablónu** — vypisujú
  všetky možné tlačové zóny produktovej šablóny (napr. FRONT, BACK, IMPRINT,
  LEFT/RIGHT SLEEVE), nie skutočne personalizované strany tejto objednávky.
  Hodnoty ako `designID`/`qty` sú v nich doslova neupravený placeholder text.
  Nedajú sa preto použiť na určenie, čo bolo naozaj potlačené.
- **Preto:** zoznam dizajnov objednávky čítať zo Zakeke **Orders API**
  `GET /v2/orders?pageSize=100&pageNumber=N` (vracia priamo pole objednávok,
  nie objekt s kľúčom `data`) — appka stránkuje (max. 3 stránky á 100,
  paralelne kvôli rýchlosti) a hľadá záznam, kde `orderNumber` sedí so
  Shopify číslom objednávky. Priame vyhľadanie podľa `code` (Zakeke interné
  ID) alebo `orderNumber` ako query parameter API nepodporuje.
- Každá položka (`items[]`) v odpovedi už obsahuje `productSku`, `productName`,
  `quantity` aj `printingFiles[] { type, url, sideName }` — **skutočne
  personalizované strany s reálnymi tlačovými PNG súbormi** (presné, použijú sa
  aj pri downloadoch v kroku 4). Objednávka bez personalizácie (čistý textil)
  buď v Zakeke vôbec nie je, alebo má všetky položky bez `printingFiles` — v
  zozname sa označí ako „Bez potlače" a v detaile ako „Iba textil bez potlače."
- Numerické Design ID (napr. 102539159, zobrazované v UI) nie je samostatné
  pole — je zakódované v názve súboru z `printingFiles[].url` (pozri §3.3).
- **Mockup na tričku per strana (FRONT/BACK/...):** oficiálne REST API
  (`GET /v3/designs/{designID}/{quantity}?modificationID=...`, dokumentované na
  docs.zakeke.com) vracia pole `previewFiles` konzistentne **prázdne** — overené
  opakovane na viacerých objednávkach a položkách, aj po tom, čo Zakeke support
  pridal `designModificationID` do Orders API presne podľa ich inštrukcií
  (nahlásené, čaká sa na vyjadrenie). Appka preto namiesto toho volá
  **nezdokumentované interné GraphQL API** `POST https://apollo.zakeke.com/graphql`
  (objavené reverzným inžinierstvom Network tabu v Zakeke merchant portáli —
  `orderDetailContentQuery`, pole `design.previews { sideName, url }`).
  Autentifikuje sa rovnakým S2S OAuth tokenom ako REST API (overené: identické
  JWT claims `clientID`/`UserID`/`accessType`). Implementácia je izolovaná v
  `lib/zakeke/internal-mockup-previews.ts` s jasným upozornením v kóde — ak
  Zakeke tento endpoint zmení/zablokuje, appka potichu spadne späť na zobrazenie
  `printingFiles` (reálny tlačový súbor bez mockupu na tričku), nie na chybu.
- Náhľady (mockup aj tlačové súbory) sa v appke načítavajú cez `/api/zakeke-image`
  (server-side proxy s allowlistom domény `*.zakeke.com`), nikdy priamo
  z prehliadača.
- Párovanie so Shopify line itemami: podľa SKU + quantity, každý Shopify
  line item sa použije nanajvýš raz (informatívne — detail objednávky
  primárne zobrazuje dizajny zo Zakeke, doplnené o variant/sklad zo Shopify,
  kde sa dá jednoznačne priradiť).

### 3.3 Overená štruktúra tlačových súborov (z reálneho ZIPu)

- Názov: `1772_15005692690757_FRONT_10003417_1_000102539159_1__White.png`
  = objednávka _ kódPoložky _ STRANA _ printArea _ x _ 000+DesignID _ qty \_ \_ farba
- PNG: RGBA s **transparentným pozadím**, 300 DPI, rozmer = celá tlačová paleta
  (napr. 4606×5787 px). Alfa kanál je spoľahlivý → automatický orez funguje.
- Priečinok `SourceFileImages` a `Summary_*.pdf` zo ZIPu výroba nepoužíva.
- **Viac plôch na jednej strane:** produkt môže mať na jednej strane viac
  tlačových plôch (napr. zástera s hornou a dolnou plochou na FRONT, overené na
  #2017). Zakeke vtedy vráti viac `printingFiles` s rovnakým `sideName`
  (`areaName` je prázdne), líšia sa len segmentom „x" v názve súboru (`_1_`,
  `_2_`). Tento segment sa na číslovanie nepoužíva — pri jedinej ploche na
  strane môže byť aj `_2_`.

### 3.4 SAP Business One — „čo sa naozaj vyrába"

**Zdroj pravdy: [docs/SAP-INTEGRATION.md](docs/SAP-INTEGRATION.md)** — pri zmene
SAP integrácie aktualizuj ten dokument aj túto sekciu.

Support mení objednávky (veľkosť, produkt, dopravu) len v SAP, preto je SAP
zdrojom pravdy pre textil, stav zákazky a dopravcu. Jedna Shopify objednávka
= 0..N zákaziek (ZL), kľúč `ORDR.NumAtCard = "merchyou.shop:" + order.name`.

- **Tok dát:** PowerShell agent na AVD číta SAP cez DI API (len `SELECT`) a
  posiela kompletný snapshot otvorených e-shop ZL na `POST /api/sap-sync`
  (jednosmerne AVD → Vercel). Endpoint je vynechaný z presmerovania na
  `/login` (middleware) a chránený výhradne hlavičkou `x-sap-sync-secret`
  (`SAP_SYNC_SECRET`, porovnanie v konštantnom čase). Telo max. 2 MB,
  validácia `zod` (`lib/sap/types.ts`), ZL mimo `merchyou.shop:#` sa ignorujú,
  prázdny zoznam sa odmietne bez `allowEmpty: true`.
- **Zmena textilu** (`lib/sap/history.ts`, unit testy na reálnych ZL 52017
  a 52021): server pri prijatí porovná riadky ZL s verziou 1 zo SAP Change
  logu a uloží `originalLines` + `textileChange` (čas a autor zmeny), nie
  celú históriu.
- **Úložisko:** Upstash Redis, kľúč `sap:snapshot:v1` (§2). Appka číta cez
  `lib/sap/snapshot.ts` (`getSapSnapshot()`, `getSapOrdersFor(orderName)`,
  cache 60 s). Chýbajúci snapshot/env alebo výpadok Upstash → `null` a appka
  funguje ako pred integráciou.
- **Dáta sú aktuálne len počas AVD relácie** (agent tam beží) — UI musí
  ukazovať vek dát (`syncedAt`).
- Agent: `tools/sap-agent/sap-sync-agent.ps1` (docs/SAP-INTEGRATION.md §12).
  Testovacie nástroje: `tools/sap-agent/` (`sample-payload.json`,
  `test-sync.ps1` — prepíše produkčný snapshot vzorovými dátami).
- **UI (v1.3):** stĺpec ZL, dopravca zo SAP a vek dát v zozname (§4.1), ZL so
  stavom, zmenený textil a čistý textil v detaile (§4.2). Dáta výhradne zo
  snapshotu (`lib/sap/snapshot.ts`); párovanie položiek so ZL
  `lib/sap/match.ts`, zobrazovacie pravidlá (dopravca, stav, vek dát, časy)
  `lib/sap/display.ts` — obe s unit testami (`npm test`). Deadline sa
  zo SAP nikdy neberie (§5).

## 4. Obrazovky

### 4.1 Zoznam objednávok (homepage)

Mobile-first zoznam/karty, na desktope tabuľka. Načítava max. 100
objednávok (od najstaršej, bez stránkovania, §3.1). Ak je ich v Shopify viac,
nad zoznamom sa zobrazí nenápadná sivá poznámka s tyrkysovou linkou vľavo:
„Zobrazených je 100 najstarších objednávok, v Shopify ich je viac — novšie sa
nenačítali." Zoznam nenačítava stav skladu (zobrazuje sa len v detaile, §3.1).
Pre každú objednávku:

- Číslo objednávky (#1772), dátum vytvorenia
- Zákazník (meno)
- Počet SKU **a** súčet kusov na potlač (napr. „2 SKU · 8 ks") — samotný počet
  SKU môže výrobu zmiasť, keďže jedno SKU môže mať quantity > 1. Ak objednávka
  nemá v Zakeke žiadnu personalizáciu (čistý textil), namiesto toho sa zobrazí
  „Bez potlače".
- Badge dopravcu: Packeta / GLS — **bez pobočky Packety** (v1.2, skôr sa
  vypisovala aj v zozname; teraz už len v detaile objednávky, §4.2, kde je aj
  poznámka/adresa výdajného miesta, ktoré ju potvrdzujú).
  **Dopravca zo SAP (v1.3):** ak má objednávka ZL v SAP snapshote, dopravca sa
  určí podľa **kódu** `shipping.code` (nie názvu): 11 Packeta, 19 Packeta
  kuriér, 2 GLS, 10 Messenger, 1 Osobný odber, iný kód → názov zo SAP
  (docs/SAP-INTEGRATION.md §10.2). Štýly len z brandingu (§9): Packeta aj
  Packeta kuriér tyrkysový, GLS šedý, Messenger plná `#231f20` s bielym
  textom, Osobný odber biele pozadie s tmavým 1px rámikom, neznámy svetlošedý
  rámik. Viac rôznych dopravcov v ZL jednej objednávky → viac badge (každý
  raz). Bez ZL → ako doteraz podľa Shopify tagov. Pobočka sa v zozname
  nezobrazuje ani pri SAP dopravcovi.
- **ZL (v1.3)** — desktop: stĺpec „ZL", mobil: riadok „ZL …" pod počtom SKU.
  Posledné 4 číslice `docNum` všetkých ZL objednávky, vzostupne, oddelené
  „, " (napr. `4829, 4830, 4831`); bez ZL v snapshote „—". Dlhý zoznam
  (#2038: 14 ZL) sa zalamuje za čiarkami — stĺpec má pevnú šírku, aby
  nezúžil stĺpce Dopravca/SAP; tie majú tiež minimálnu šírku, aby sa ich
  badge bežne nezalamovali (zalomiť sa však stále vedia, §9).
- **Vek SAP dát (v1.3)** — vedľa aktuálneho dátumu nad zoznamom malý text
  „SAP: pred X min" (zo `syncedAt` snapshotu, počítané na serveri pri
  renderi). Dáta staršie ako 60 min → šedý text „SAP dáta neaktuálne
  (pred X h)" (údaje sa stále zobrazujú). Bez snapshotu sa nezobrazí nič
  a zoznam funguje ako pred SAP integráciou.
- Badge „čaká na SAP" ak chýba tag `SAP processed`
- **Riadok pod nadpisom „Nevybavené objednávky" (v1.2)**, rovnaký na mobile
  aj desktope, zoskupuje dva ovládacie/informačné prvky týkajúce sa deadlinu
  (nadpis a aktuálny dátum ostávajú na svojej vlastnej úrovni vyššie, §4.1):
  - **Checkbox „Zoradiť podľa deadline"** — na klientovi (rádovo desiatky
    objednávok, ďalší request na server by bol zbytočný a pomalší; ak by to
    niekedy nestačilo, rieši sa to zvlášť neskôr). Zaškrtnutie zoradí podľa
    deadlinu (najbližší termín hore), odškrtnutie je zároveň jeho vlastný
    reset — vráti presne predvolený stav (podľa dátumu vytvorenia, najstaršie
    hore), netreba naň samostatné tlačidlo. Objednávky bez deadlinu („—")
    pri zoradení podľa deadlinu vždy skončia na konci zoznamu — nie zamiešané
    medzi ostatnými (logika `lib/order-sort.ts`, s unit testami práve na
    tento prípad, `npm test`). Zámerne bez viacerých kritérií/smerov/
    vyhľadávania podľa čísla objednávky — vyskúšané, no v praxi to výrobu len
    mýlilo (nejasné šípky pri stĺpcoch) a vyhľadávanie sa nevyužívalo, len
    zaberalo miesto.
  - **Pill „Objednávky po deadline: N"** — pozadie rovnaké ako badge „čaká
    na SAP" (`--color-warning-bg`, §9, žiadny nový odtieň), ale text aj
    číslo N sú tmavé (bežná farba textu) a regular rezom (nie bold ako
    ostatné badge) — je to len doplnková informácia, plné červené vyzeralo
    príliš agresívne na niečo, čo len dopĺňa zoznam nižšie (samotné červené
    zvýraznenie zostáva na konkrétnych riadkoch/kartách). N = počet
    objednávok s `overdue === true` (rovnaká hodnota, akú čítajú
    karty/riadky na červené zvýraznenie — presná definícia „po termíne" v
    §5 — nemôže sa s nimi teda nikdy rozísť). Objednávky bez deadlinu sa
    nepočítajú. Číslo je nezávislé od triedenia (zaškrtnutie checkboxu vyššie
    mení len poradie, nie počet). **Pri N = 0 sa pill vôbec nezobrazuje**
    (nie neutrálny sivý „0") — zámerne: je to výstražný prvok, ktorého
    zmyslom je upútať pozornosť na problém; trvalo prítomná (čo aj
    neutrálna) nula by časom naučila výrobu pill ignorovať, kým jeho úplná
    neprítomnosť jasne znamená „žiadny problém".
- **Celý riadok (desktop) / celá karta (mobil) je klikateľná** do detailu
  objednávky — nie len číslo objednávky. Riešené dvoma prekrývajúcimi sa
  `<a>` prvkami (nie `onClick` s programovým presmerovaním, ktoré by zabilo
  stredný klik/Ctrl+klik/pravý klik/klávesnicu): neviditeľný `<a>` roztiahnutý
  cez celú plochu riadku/karty (`position:absolute; inset:0`) zabezpečuje klik
  kdekoľvek, vytiahnutý z klávesovej navigácie (`tabIndex={-1}`,
  `aria-hidden`); číslo objednávky zostáva svoj vlastný `<a>` navrchu
  (vyšší z-index) — jediné miesto, kde je text pod kurzorom myši skutočne
  označiteľný/kopírovateľný, a jediný focusovateľný/čitateľný cieľ pre
  klávesnicu a čítačky obrazovky. Jemný hover (`border-color`/`background`)
  na celom riadku/karte signalizuje klikateľnosť — na objednávkach po
  termíne (červené pozadie, §5) rieši rovnaký efekt `filter: brightness()`
  namiesto zmeny farby pozadia, lebo `border-color`/`background` z bežného
  hoveru má nižšiu špecifickosť než červené pozadie a bez toho by na týchto
  riadkoch/kartách hover nemal žiadny viditeľný efekt. Rovnaký princíp (vlastný
  `<a>`/tlačidlo s vyšším z-indexom nad neviditeľným odkazom) platí pre
  akýkoľvek ďalší interaktívny prvok, ktorý by sa v riadku v budúcnosti
  pridal — inak by ho neviditeľný odkaz prekryl.

### 4.2 Detail objednávky

Hlavička: číslo, „Vytvorená"/„Deadline" (§5), zákazník, dopravca (+ pobočka
Packety), **SAP indikátor** — „SAP ✓" (chip, keď je tag `SAP processed`
prítomný) alebo badge „čaká na SAP" (keď chýba) — a napokon **ostatné tagy**
objednávky okrem `SAP processed`/`zasilkovna_selected`/`zasilkovna_unselected`
(v1.2, tie sa už zobrazujú vyššie vo vlastnej zrozumiteľnej podobe — dopravca
a SAP indikátor — takže v surovom zozname tagov by boli duplicitné a len
zaberali miesto pre budúce etapy), **„Poznámka Zákazník:"** — ak je vyplnená.
Zdroj: štandardné Shopify pole `Order.note` — v praxi ide o poznámku, ktorú si
zákazník napísal sám do poľa poznámky na stránke pokladne (checkout) pri
objednávke (overené na reálnych dátach: obsahuje typicky konkrétne pokyny k
tlači alebo otázky zákazníka, napr. „Stihame tlac do 25.9.?"), nie o interný
štítok od zamestnanca ani o `customAttributes` (to sú len údaje k výdajnému
miestu Packety). Appka toto pole nikdy nezapisuje, len číta.

**Poznámka výroba (v1.2)** — samostatný blok hneď nad sekciou „Položky",
editovateľné textové pole pre internú poznámku výroby (nesúvisí so
zákazníckou poznámkou vyššie). V prázdnom stave nízke (2 riadky), výška
rastie automaticky podľa obsahu bez vnútorného scrollovania — prepočítava sa
pri písaní aj pri zmene šírky okna (napr. otočenie telefónu na šírku; bez
toho by rovnaký text pri užšej šírke potreboval viac riadkov, ale zostala by
platiť výška vypočítaná pre pôvodnú šírku, takže spodok textu by vyzeral
orezaný). **Pozadie poľa je sivé len pri fokuse** (spolu s tyrkysovým
okrajom) — mimo fokusu splýva s bielou kartou okolo (len tenký okraj
naznačuje editovateľné pole), aby pole nepôsobilo, akoby doň bolo treba
stále niečo písať/mazať — poznámka je primárne na čítanie, edituje sa
zámerne. Ukladanie:
automaticky ~1,5s po tom, čo používateľ prestane písať (debounce — kratšie by
zbytočne zaťažovalo Shopify Admin API zápismi na každé slovo, dlhšie
zväčšuje riziko straty rozpísaného textu), istotne aj pri opustení poľa
(blur). Viditeľný stav „Ukladá sa…"/„Uložené"/chybová hláška s možnosťou
skúsiť znova (text sa pri chybe nezahadzuje). Pri odchode zo stránky sa
poznámka ukladá troma spôsobmi súčasne, podľa toho, ako presne k odchodu
dôjde: `visibilitychange` (prepnutie na inú appku/kartu, zamknutie
obrazovky — spoľahlivejšie než `beforeunload` na mobile, kde sa
`beforeunload` často vôbec nespustí) cez `navigator.sendBeacon` (funguje aj
tesne pred zatvorením stránky, na rozdiel od bežného `fetch`, ktorý môže byť
prehliadačom prerušený skôr, než request odíde); odpojenie komponentu pri
klientskej navigácii (napr. „Späť na zoznam" — nespustí ani
`beforeunload`, ani `visibilitychange`, keďže dokument sa nezatvára).
**Detekcia súbežnej editácie:** appka nemá užívateľské účty, takže dvaja ľudia
môžu písať do tej istej poznámky naraz. Zámky appka nepoužíva (vyžadovalo by
vlastné úložisko), ale rozpozná konflikt — klient si pri načítaní zapamätá
poslednú známu hodnotu a pri každom zápise ju pošle na porovnanie s aktuálnou
hodnotou na Shopify (§2); ak sa líšia, appka namiesto tichého prepísania
upozorní a ponúkne „Načítať aktuálnu verziu" alebo „Použiť moju verziu".
(Cez `sendBeacon` sa konflikt rozpoznať nedá — „fire-and-forget", žiadna
odpoveď — zistí sa až pri ďalšom zápise.)

**SAP v hlavičke detailu (v1.3)** — len ak má objednávka ZL v snapshote:

- **Dopravca zo SAP** (rovnaké mapovanie a štýly ako v zozname, §4.1). Jeden
  dopravca → jeden badge bez čísel ZL. Viac dopravcov → riadok na každého vo
  formáte `GLS – ZL 4819, 4820`.
- **Pobočka Packety** zo SAP (`pickupPointName`) **len pri kóde 11** —
  pri iných kódoch v SAP môžu zostať staré údaje o pobočke (napr. #2040:
  Osobný odber, ale v SAP aj Shopify stále Z-BOX), preto sa vtedy
  nezobrazuje vôbec. Kód 11 bez pobočky v SAP → pobočka zo Shopify.
- **ZL bez priradenej položky** (ZL s dizajnom, ktorá nesedí na žiadnu
  kartu, docs/SAP-INTEGRATION.md §7 krok 4; ZL s čistým textilom bez
  zodpovedajúcej položky; ZL bez `docType`): riadok „ZL bez priradenej
  položky: ZL 4831 · {popis textilu zo SAP} · {pill stavu} {čas}". Čistý
  textil s položkou sa v hlavičke nezobrazuje — jeho ZL je na karte položky
  (nižšie). Doťahuje
  sa na pozadí spolu s položkami (potrebuje Zakeke dizajny), zvyšok hlavičky
  na neho nečaká.

Potom sekcia **„Položky (N SKU · M ks spolu)"** — zámerne nie „Dizajny"
(počíta všetky SKU objednávky, nie len personalizované) — s **kartou pre
každú položku** (line item, zo Zakeke):

- Hlavička karty: **SKU** vľavo (nie poradové „D1", „D2" — to by pri
  zdieľanom dizajne pôsobilo ako 2 odlišné dizajny, viď nižšie), Design ID
  pre krížovú kontrolu a checkbox „Vytlačené" (v1.2) vedľa SKU pillu.
  Na širších obrazovkách (od 480px) je všetko na jednom riadku (Design ID
  vpravo); pod 480px je Design ID vždy na samostatnom riadku pod SKU a
  checkboxom. Toto prepínanie je **podľa šírky obrazovky (media query), nie
  podľa obsahu konkrétnej karty** — zámerne: reálne meranie (Playwright,
  Chromium, šírka 412px = Pixel 7A) ukázalo, že dostupná šírka v hlavičke je
  len ~346px a obsah (SKU pill + checkbox + Design ID) potrebuje 338–350px
  podľa presnej šírky číslic v danom SKU/Design ID — teda na hranici. Keby sa
  zalamovanie nechalo na prehliadači (podľa toho, či sa obsah "náhodou"
  zmestí), rôzne položky v tej istej objednávke by sa zalamovali rôzne, hoci
  majú rovnako dlhé SKU aj Design ID — presne to sa aj dialo, kým sa toto
  neopravilo. (Predtým sme si mylne mysleli, že príčinou je automatické
  rozpoznávanie telefónnych čísel v iOS Safari — vyvrátené tým, že sa to isté
  dialo aj na Androide; `metadata.formatDetection` v `app/layout.tsx` je
  napriek tomu ponechané ako všeobecne rozumné vypnutie tejto automatiky.)
- **Riadok ZL (v1.3)** — `ZL: 212604819` (celé číslo) na **samostatnom
  riadku hneď pod hlavičkou karty**, nie v nej: hlavička je na mobile na
  hranici šírky a jej zalamovanie podľa media query (vyššie) sa nemení
  (overené Playwright na 390, 412 aj 1280 px — všetky hlavičky kariet
  rovnako vysoké, žiadne horizontálne pretečenie). Za číslom pill so
  **stavom zákazky** zo SAP (text z číselníka, napr. „Na ceste") a vedľa
  drobným šedým písmom „aktualizované {d. m. hh:mm}" zo `syncedAt`
  (Europe/Bratislava). Pill je neutrálne šedý, stavy 63 Nedostupný textil
  a 70 Prerušená výroba/Prestoj majú pozadie `--color-warning-bg`. Ak je
  `syncedAt` starší než 60 min, celý riadok ZL (číslo, pill aj čas) sa jemne
  spriehľadní (`opacity: 0.5`) — žiadna výstražná farba ani tučné písmo,
  údaj má pôsobiť ako menej dôležitý, nie ako chyba. ZL bez stavu v SAP →
  len čas, bez pillu. Na úzkom displeji sa pill s časom zalomí
  pod číslo ZL ako celok. Karta, ku ktorej sa ZL nenašla (§7
  docs/SAP-INTEGRATION.md), ukáže šedé „ZL: nepriradené". Objednávka bez ZL
  v snapshote (alebo bez snapshotu) → karta bez riadku ZL, ako predtým.
- **Párovanie položky so ZL** (`lib/sap/match.ts`, docs/SAP-INTEGRATION.md
  §7): kandidáti len ZL s `docType "5"`. Páruje sa **skupina kariet s
  rovnakým Design ID** (Zakeke „aplikovať na všetky veľkosti" = viac kariet,
  ale v SAP jedna ZL s viacerými riadkami, #2046), nie samotné SKU — to isté
  SKU býva vo viacerých ZL tej istej objednávky (#2038). Primárne podľa
  pôvodného SKU (`originalLines`), fallback bez histórie: presná zhoda SKU →
  iný variant toho istého originálneho produktu (dohľadanie originálu podľa
  SKU ako pri skladoch, §3.1) → vylučovacia metóda → „ZL: nepriradené".
- **Čistý textil (v1.3)** — karty položiek bez personalizácie (sekcia
  „Ostatné položky (bez personalizácie)" aj „Iba textil bez potlače") majú
  rovnaký riadok ZL so stavom a časom synchronizácie, ako personalizované:
  samostatný riadok pod hlavičkou karty (tou je názov produktu). Párujú sa
  so ZL s `docType "3"` — každá položka podľa pôvodného SKU
  (`originalLines`), fallback presná zhoda SKU; viac položiek čistého textilu
  zdieľa jednu ZL. Zmena textilu v SAP sa zobrazí rovnako ako pri
  personalizovanej položke (nižšie).
- **Zmenený textil (v1.3)** — ak má priradená ZL `textileChange`, hlavný
  údaj o textile je aktuálny textil zo SAP (`lines[].description` a
  množstvo) namiesto názvu produktu a variantu zo Shopify; pod ním nenápadný
  varovný chip „Zmenené v SAP {d. m. rrrr hh:mm} · {iniciály}" (používateľ
  SAP len iniciálami: „Vladimír Horvát" → „VH", jednoslovné meno, napr.
  „B1i", celé; v snapshote zostáva celé meno) a menším prečiarknutým textom
  „pôvodne objednané: {SKU zo Shopify} {variant}" (napr. „pôvodne objednané:
  G000822 White / L"). Skladové
  hodnoty Shopify sa pri zmenenom textile nezobrazujú (patria k pôvodnému
  SKU). Pri fallbacku bez histórie rovnaký chip bez času — „Zmenené v SAP"
  (iný variant), „Zmenené v SAP · skontroluj" (vylučovacia metóda). Dlhý
  popis textilu sa zalamuje (nič nepreteká).
- **Checkbox „Vytlačené"** vždy plne viditeľný (mimo stlmenej časti nižšie —
  inak by sa po označení ťažšie hľadal na odznačenie). Dotyková plocha min.
  44×44 px (samotný vizuálny štvorček je menší, 18px — dotykovú plochu dopĺňa
  padding na celom labeli). Reaguje okamžite (optimistický update), zápis
  beží na pozadí; ak zlyhá, checkbox sa vráti a zobrazí sa hláška
  „Nepodarilo sa uložiť stav. Skús to znova." Označenie vizuálne stlmí
  zvyšok karty (info, náhľady, download tlačidlá — opacity 0.4, teda na
  40 %), no náhľady aj tlačidlá zostávajú plne funkčné a klikateľné. Stav je
  zdieľaný medzi zariadeniami (zapísaný v Shopify metafielde, §2), nie len
  lokálne v prehliadači. **Odznačenie (návrat na „nevytlačené") si vyžaduje
  potvrdenie** v malom okienku („Naozaj chceš odznačiť túto položku ako
  nevytlačenú?", Áno/Nie, v štýle appky podľa §9) — označenie samotné
  potvrdenie nepotrebuje. Dôvod: náhodný dotyk pri stroji (napr. v
  rukaviciach) by inak mohol nechtiac zrušiť už odpracovaný stav.
- Náhľad(y) — obrázky per strana (mockup na tričku, ak sa podarilo načítať;
  fallback na reálny tlačový súbor), veľké, klikateľné na zväčšenie.
- Názov produktu, variant (farba/veľkosť zo Shopify), **množstvo kusov**
  (zvýraznené tučným písmom — najdôležitejší údaj pre rozhodnutie čo/koľko
  tlačiť teraz vs. neskôr, napr. pri čiastočnom plnení kvôli chýbajúcemu
  skladu na inej veľkosti).
- Hodnoty oboch skladov: `custom.stock_merchyou` (sklad MERCHYOU) a
  `custom.stock_suppliers` (sklad dodávateľa)
- Pre každú customized stranu (FRONT/BACK/…), na jednom riadku
  `{STRANA} ⬇ DTG ⬇ DTF (orezané)`:
  - tlačidlo **⬇ DTG** — originál PNG od Zakeke bez zmeny (zachovaný rozmer
    palety)
  - tlačidlo **⬇ DTF (orezané)** — PNG orezané na hranice grafiky
    (server-side `sharp`: trim podľa alfa kanála)
- Layout: mobile-first (náhľady hore, tlačidlá pod nimi); na desktope
  (od 720px) mriežka náhľadov vľavo a tlačidlá vpravo od nej v jednom riadku,
  aby sa nemuselo scrollovať. Overené aj pre 7 strán s najdlhšími názvami
  (napr. „LEFT SH. SLEEVE").
- Voliteľne (podľa miesta v UI): nenápadný link „Summary PDF (Zakeke)"
- **Karty sa NEZLUČUJÚ**, aj keď viac SKU zdieľa identický dizajn (napr. rovnaký
  print aplikovaný na 4 veľkosti jedného produktu — bežné pri Zakeke funkcii
  "aplikovať na všetky veľkosti", overené na reálnej objednávke #1779: rovnaké
  Design ID, pixel-identický obsah aj rozmery na všetkých veľkostiach). Dôvod:
  výroba niekedy tlačí objednávku po častiach (napr. jedna veľkosť chýba na
  sklade), takže potrebuje vidieť a sťahovať každú SKU samostatne.
- **Identifikácia karty pri downloade je podľa indexu položky v poli**
  (`itemIndex` v `/api/download`), **nie podľa Design ID** — viacero položiek
  môže zdieľať to isté Design ID (vyššie), takže lookup podľa Design ID by
  vždy vrátil prvý výskyt bez ohľadu na to, ktorú kartu si operátor klikol
  (nájdené a opravené pri testovaní objednávky #1779).
- **Rovnako aj strana sa pri downloade identifikuje podľa indexu** v poli
  súborov položky (`sideIndex`), **nie podľa názvu strany** — jedna strana môže
  mať viac plôch s rovnakým `sideName` (§3.3) a lookup podľa názvu by vždy
  vrátil prvú plochu (nájdené a opravené na #2017). Opakujúce sa názvy strán
  sa v UI číslujú podľa poradia v rámci strany („FRONT 1", „FRONT 2"; strana
  s jedinou plochou ostáva bez čísla) — `lib/side-labels.ts`, s unit testami.
  V názve súboru bez medzery: `…-FRONT1-…`, `…-FRONT2-…`.

### 4.3 Pomenovanie súborov pri downloade

Zrozumiteľné pre výrobu, jednoznačné aj pri viacerých dizajnoch s rovnakým SKU
a stranou: `{objednávka}-D{poradie}-{SKU}-{STRANA}-{qty}ks-{DTG|DTF}.png`
napr. `1772-D3-278448-FRONT-1ks-DTF.png`. Formát ľahko upraviteľný na jednom
mieste v kóde (výroba ho ešte doladí).

## 5. Výpočet deadlinov

Termín dodania sa vyhodnocuje **presne raz** a natrvalo zapisuje ako order
metafield — appka ho pri zobrazení už nikdy neprepočítava (`custom.deadline_type`,
`custom.delivery_deadline`, namespace `custom`, appka má scope `write_orders`).

- **Klasifikácia typu deadlinu:** pre každý line item sa porovná
  `custom.stock_merchyou` **originálneho** produktu (nájdeného podľa SKU —
  nie zakeke-design klonu, viď §3.1) so `quantity`. Ak má položka dostatočný
  sklad (`stock_merchyou >= quantity`), je to 3-dňová položka, inak 12-dňová.
  Chýbajúci/needitovateľný sklad sa berie konzervatívne ako 12-dňový (radšej
  dlhší sľúbený termín, než omylom kratší).
- **Deadline objednávky:** dátum vytvorenia + 12 pracovných dní, ak má
  objednávka aspoň jednu 12-dňovú položku, inak + 3 pracovné dni.
- **Pracovné dni:** pondelok–piatok, mínus slovenské štátne sviatky — fixné
  dátumy (1.1., 6.1., 1.5., 8.5., 5.7., 29.8., 1.9., 15.9., 1.11., 17.11.,
  24.–26.12.) a Veľký piatok + Veľkonočný pondelok počítané algoritmicky
  (Meeus/Jones/Butcher). Implementácia: `lib/slovak-calendar.ts`, s unit
  testami (`lib/slovak-calendar.test.ts`, `npm test`).
- **Kedy sa počíta:**
  1. **Webhook** `orders/create` (`app/api/webhooks/orders-create/route.ts`) —
     overí HMAC podpis (`X-Shopify-Hmac-Sha256`, `SHOPIFY_CLIENT_SECRET`, nad
     surovým telom requestu), spočíta a zapíše oba metafieldy pri vzniku
     každej novej objednávky.
  2. **Backfill** (`app/api/admin/backfill-deadlines/route.ts`, chránené
     session cookie) — jednorazová/opakovateľná admin akcia, ktorá dopočíta
     deadline pre existujúce unfulfilled objednávky, ktorým metafield ešte
     chýba (napr. vznikli pred nasadením webhooku).
- **Registrácia webhooku:** cez Shopify Admin GraphQL API
  (`webhookSubscriptionCreate`/`Update`, appka už má funkčnú S2S autentifikáciu
  — netreba Shopify CLI ani Partner Dashboard), jednorazovo zavolaním
  `app/api/admin/register-webhook/route.ts` (chránené session cookie,
  idempotentné). `callbackUrl` sa skladá z env `APP_BASE_URL` (stabilná
  produkčná doména appky, nie deployment-špecifická URL s hashom).
- **Zobrazenie:** zoznam objednávok má stĺpce „Vytvorená" a „Deadline"
  (čítané priamo z metafieldu; chýbajúci metafield → „—"). Objednávky po
  termíne majú jemné červené pozadie a červený dátum. Vedľa nadpisu je
  aktuálny deň a dátum po slovensky (`lib/format.ts`).
  **„Po termíne" je definované ako `deliveryDeadline < dnešný dátum`**
  (ostré porovnanie, `isOverdue()` v `lib/format.ts`, dátum v Europe/
  Bratislava) — objednávka s deadlinom napr. 20. 9. sa za oneskorenú
  považuje až **21. 9.**, v deň samotného deadlinu ešte nie (má "dnes je
  posledný deň", nie "mešká"). Toto je jediné miesto, kde sa táto podmienka
  počíta — homepage aj detail objednávky (aj počítadlo v pille, §4.1) čítajú
  ten istý výsledok (`order.overdue`), nikdy si ho neprepočítavajú vlastnou
  kópiou logiky, aby sa nemohli rozísť.
  Zoznam (mobile karty aj desktop tabuľka) a detail objednávky majú zámerne
  **odlišný vizuálny štýl** pre tie isté dva dátumy: zoznam kompaktný
  (dátumy v rohu karty/stĺpce, jeden riadok na dátum, na rýchle skenovanie
  veľkého počtu objednávok), detail výraznejší „popisok nad hodnotou" blok
  (viac priestoru, dôraz na prehľadnosť pri jednej konkrétnej objednávke).
  Rovnaký komponent na oboch miestach pôsobil ako neúplná kópia, nie ako
  dve zámerne odlíšené úrovne informácie.

## 6. Mimo rozsahu MVP (verzia 1.1+)

- Druhý e-shop merchshop.com (bez Zakeke) — mimo rozsahu.
- Push notifikácie, užívateľské účty, história.
- Vizuálne odlíšenie 3-dňových položiek priamo v detaile objednávky.
- Zvýraznenie objednávok, ktorým deadline „práve ide" (deň pred termínom,
  oranžová/žltá) — druhý, samostatný stav vedľa už existujúceho „po termíne"
  (§5). Pripravené na doplnenie bez prepisu: analogicky k `isOverdue()`
  pribudne vlastná funkcia (napr. `isDueSoon()`) v `lib/format.ts`, per-row
  boolean pole (ako `overdue`) a vlastné CSS modifikátory (`--due-soon`) —
  oba stavy sa navzájom vylučujú (dátum nemôže byť naraz aj "deň pred", aj
  "po termíne"), takže nehrozí konflikt medzi existujúcim a novým
  zvýraznením ani medzi ich počítadlami.

## 7. Akceptačné kritériá MVP

1. Po prihlásení heslom vidím zoznam všetkých unfulfilled objednávok
   z merchyou.shop, zoradený podľa dátumu vytvorenia, s tagmi SAP/dopravca.
2. Zoznam je triedený podľa dátumu vytvorenia a pri položkách v detaile
   vidím aktuálne skladové hodnoty stock_merchyou a stock_suppliers.
3. V detaile objednávky #1772 vidím 4 dizajny (102539156–159), každý so
   správnym SKU, množstvom, náhľadmi FRONT aj BACK.
4. Viem stiahnuť samostatne FRONT dizajnu „07" ako DTG (plná paleta
   4606×5787) aj ako DTF (orezané na grafiku, transparentné pozadie
   zachované) so zrozumiteľným názvom súboru.
5. Appka je pohodlne použiteľná na mobile (šírka ~390 px) aj na desktope.
6. Žiadny API kľúč sa nenachádza vo frontend kóde ani v Git repozitári
   (.env v .gitignore, na Verceli env variables).
7. Pri vzniku novej objednávky appka automaticky zapíše typ deadlinu a termín
   dodania ako order metafield (§5); zoznam objednávok zobrazuje „Vytvorená"
   a „Deadline" čítané z tohto metafieldu, s červeným zvýraznením po termíne,
   bez prepočtu pri zobrazení.
8. **SAP (v1.3):** v zozname pri #2045 vidím 5 ZL (`4829, 4830, 4831, 4832,
   4833`). V detaile #2045 vidím 4 karty s ZL 212604829/831/832/833 a na
   karte položky bez personalizácie (446502) „ZL: 212604830" (v hlavičke
   detailu žiadny riadok „Čistý textil"); pri 2 položkách chip „Zmenené v SAP
   19. 10. 2026 12:25 · VH" (ZL 4829, „pôvodne objednané: 752002 Natural
   Raw / L") a „Zmenené v SAP 19. 10. 2026 12:31 · VH" (ZL 4833, „pôvodne
   objednané: G000822 White / L"), aktuálny textil zo SAP s veľkosťou M. Pri
   #2040 vidím dopravcu „Osobný odber" bez pobočky (v zozname aj v detaile).
   Pri SAP dátach starších ako 60 min je riadok ZL na kartách jemne
   spriehľadnený (bez výstražnej farby) a nad zoznamom je šedé „SAP dáta
   neaktuálne (pred X h)"; badge dopravcu ani stĺpec ZL sa nemenia. Jedna
   chybná ZL zo SAP nezablokuje sync ostatných (vráti sa v `skipped`).
   Deadline sa nemení a naďalej sa číta z metafieldu.

## 8. Postup vývoja (odporúčané poradie pre Claude Code)

1. Kostra projektu + prihlásenie heslom + layout (mock dáta).
2. Shopify integrácia: zoznam objednávok, tagy, skladové metafieldy.
3. Zakeke integrácia: OAuth, dizajny objednávky, náhľady.
4. Download endpointy: DTG proxy + DTF trim cez sharp.
   - 4b. Výkon (cache, prefetch, skeleton) a branding (§9).
5. Doladenie UI podľa spätnej väzby výroby.
6. Presné deadliny cez webhook `orders/create` + backfill + UI stĺpce (§5).
7. SAP integrácia — backend: `POST /api/sap-sync`, výpočet zmeny textilu,
   snapshot v Upstash Redis, čítanie snapshotu (§3.4,
   docs/SAP-INTEGRATION.md). Potom UI podľa docs/SAP-INTEGRATION.md §10.

## 9. Branding

- **Fonty:** Metropolis, self-hosted cez `@font-face` (`public/brand/*.woff2`,
  žiadny externý CDN/Google Fonts). Len dva rezy — Light (300) ako predvolený
  pre bežný text, Bold (700) na nadpisy (`h1`/`h2`/`h3`) a zvýraznené prvky
  (badge, tlačidlá, čísla objednávok). Všetky ostatné `font-weight` hodnoty
  v CSS sú preto zjednotené na 300/700 — medzihodnoty (napr. 600) by prehliadač
  bez zodpovedajúceho rezu len falšoval (font synthesis), čo pri Metropolise
  vyzeralo nekonzistentne.
- **Farby:** primárna tmavá `#231f20` (text, pozadie hlavičky appky),
  akcentová tyrkysová `#8ec1c3` (primárne tlačidlá, aktívne/hover stavy,
  badge dopravcu Packeta — plná tyrkysová plocha s tmavým textom, nie
  vlastný odtieň). Text na tyrkysovom pozadí je tmavý (`#231f20`), nie biely
  — biely má na tejto farbe slabý kontrast. **Zámerne žiadne ďalšie farebné
  kombinácie** (napr. vlastný "zelenomodrý" odtieň pre badge dopravcu) — iba
  čierna/biela/odtiene šedej/tyrkysová, s výnimkou červenej na badge „čaká
  na SAP" (zámerne negatívna/varovná informácia). Zvyšok (pozadie, karty,
  okraje) ostáva neutrálny svetlý, bez zmeny.
- **Logo:** `public/brand/icon_MY.svg` — v hlavičke appky (vedľa názvu),
  na login stránke (nad nadpisom) a ako favicon (`app/layout.tsx` →
  `metadata.icons`). Middleware musí mať `/brand` vo výnimke z auth
  presmerovania (logo/fonty musia byť dostupné aj na neprihlásenej
  `/login` stránke) — inak sa tvária ako rozbitý obrázok/font, keďže
  request na ne presmeruje na `/login` namiesto vrátenia súboru.
- **Badge nesmú mať `white-space: nowrap`** — pobočka Packeta môže byť
  dlhá (napr. „Z-BOX Liptovský Mikuláš, Hrušková 514/9 (COOP Jednota)"),
  pri `nowrap` preteká cez okraj karty na mobile. Musia sa vedieť zalomiť
  (`white-space: normal` + `min-width: 0`, keďže ide o flex item).
- **Variant produktu (farba/veľkosť) sa zobrazuje ako samostatný chip**
  (`.variant-chip`), nie pripojený k názvu produktu bodkou — pri dlhších
  názvoch produktu bola bodka prakticky neviditeľná. Info blok (SKU, názov,
  variant, množstvo, sklady) používa spoločný `.info-stack` wrapper s
  jednotným rozostupom (flex `gap`) namiesto ručne ladeného `margin-top`
  na každom riadku.

## 10. História verzií

- **v1.0** — MVP podľa akceptačných kritérií §7, body 1–6: prihlásenie
  heslom, zoznam unfulfilled objednávok zo Shopify (tagy SAP/dopravca),
  detail objednávky s dizajnmi a náhľadmi zo Zakeke, samostatný download
  DTG/DTF per strana, mobile-first UI, žiadne API kľúče v kóde/repozitári.
- **v1.1** — Presné deadliny: výpočet a zápis `custom.deadline_type` /
  `custom.delivery_deadline` pri vzniku objednávky cez webhook
  `orders/create`, jednorazový backfill pre staršie objednávky, stĺpce
  „Vytvorená" a „Deadline" v zozname objednávok (§5, akceptačné kritérium
  §7 bod 7).
- **v1.2 (rozpracované)** — Checkbox „Vytlačené" pri každej položke v detaile
  objednávky, zdieľaný medzi zariadeniami cez order metafield
  `custom.printed_items` (§2, §4.2). Premenovanie „Poznámka:" na „Poznámka
  Zákazník:" pre jasné odlíšenie od nového editovateľného poľa „Poznámka
  výroba" (interná poznámka výroby, order metafield `custom.production_note`,
  autosave s detekciou súbežnej editácie — §2, §4.2). Zoznam objednávok:
  checkbox „Zoradiť podľa deadline" (na klientovi, odškrtnutie = reset),
  klikateľný celý riadok/karta do detailu a pill „Objednávky po deadline: N"
  vedľa nadpisu, počítaný z rovnakej `isOverdue()` logiky ako červené
  zvýraznenie (§4.1, §5). Doladenia: badge dopravcu v zozname bez pobočky
  Packety (len v detaile, §4.1, §4.2), text „GLS (nevybraná Packeta)" skrátený
  z pôvodného „GLS (nevybraná pobočka Packeta)" (§3.1), v detaile objednávky
  zjednotený SAP indikátor („SAP ✓"/„čaká na SAP") a odstránené duplicitné
  surové tagy `SAP processed`/`zasilkovna_selected`/`zasilkovna_unselected`
  zo zoznamu ostatných tagov (§4.2). Oprava: produkty s viacerými tlačovými
  plochami na jednej strane (napr. zástera, 2× FRONT) — download podľa
  `sideIndex`, popisky „FRONT 1"/„FRONT 2" (§3.3, §4.2).
- **v1.3 (rozpracované)** — SAP Business One, backend (§3.4,
  docs/SAP-INTEGRATION.md): endpoint `POST /api/sap-sync` pre SAP agenta
  (secret v hlavičke, limit 2 MB, `zod` validácia, filter e-shopu, ochrana
  pred prázdnym snapshotom), výpočet zmeny textilu zo SAP Change logu
  (`lib/sap/history.ts`), snapshot v Upstash Redis (`sap:snapshot:v1`) a jeho
  čítanie s cache 60 s (`lib/sap/snapshot.ts`), testovacie nástroje
  `tools/sap-agent/` a agent `sap-sync-agent.ps1` (avd-ps-1.3).
  **UI v1:** stĺpec/riadok „ZL", dopravca zo SAP podľa kódu (nové badge
  Messenger, Osobný odber, iný), vek SAP dát nad zoznamom (§4.1); v detaile
  dopravca zo SAP (viac dopravcov → riadok na každého s číslami ZL), pobočka
  Packety len pri kóde 11, riadok „ZL: …" so stavom zákazky a časom
  synchronizácie pod hlavičkou karty (aj na kartách čistého textilu, ZL
  s `docType "3"`), pri neaktuálnych dátach jemne spriehľadnený; zmenený
  textil zo SAP s časom a iniciálami autora zmeny a „pôvodne objednané:
  {SKU} {variant}"; „ZL bez priradenej položky" v hlavičke (§4.2).
  Párovanie podľa Design ID skupín a čistého textilu podľa SKU
  (`lib/sap/match.ts`), zobrazovacie pravidlá `lib/sap/display.ts`, obe
  s unit testami; akceptačné kritérium §7 bod 8. Tolerancia chybných ZL
  v `/api/sap-sync` (každá ZL validovaná samostatne, vynechané v `skipped`,
  povolené prázdne SAP polia) a agent avd-ps-1.3 (`try/catch` okolo syncu, vypnutý QuickEdit, `generatedAt` pred čítaním zo SAP,
  log vynechaných ZL) — docs/SAP-INTEGRATION.md §8, §12.
  **Opravy:** zoznam zobrazoval len prvých 50 unfulfilled objednávok
  (pri 56 chýbalo 6 najnovších) — limit zvýšený na 100 bez stránkovania,
  pri prekročení upozornenie nad zoznamom (cena dotazu ~220 z 1000 bodov;
  §3.1, §4.1). Hromadné načítanie skladu pre celý zoznam sa orezávalo
  limitom 250 variantov (Zakeke klony zdieľajú SKU, chýbal sklad pre 55
  zo 130 SKU) — zoznam sklad už nenačítava a backfill deadlinov ho
  zisťuje po jednej objednávke, rovnako ako webhook (§3.1).
