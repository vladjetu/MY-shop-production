import { formatSlovakDayDate, isOverdue } from "@/lib/format";
import { formatSapAge, formatZlShortList, sapCarrierGroups } from "@/lib/sap/display";
import { getSapSnapshot } from "@/lib/sap/snapshot";
import {
  ShopifyOrder,
  UNFULFILLED_ORDERS_LIMIT,
  fetchUnfulfilledOrders,
  getShopifyCarrierBadge,
  getTotalQuantity,
  hasSapProcessed,
} from "@/lib/shopify/orders";
import { fetchOrderDesigns, fetchOrderNumbersWithDesigns } from "@/lib/zakeke/designs";
import { OrdersList, OrderRow } from "@/components/OrdersList";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  let orders: ShopifyOrder[] = [];
  let hasMoreOrders = false;
  let loadError: string | null = null;

  // SAP snapshot (Upstash) sa číta paralelne so Shopify. Nikdy nehádže — bez
  // snapshotu (null) sa zoznam správa ako pred SAP integráciou (§10.4).
  const sapSnapshotPromise = getSapSnapshot();

  try {
    ({ orders, hasNextPage: hasMoreOrders } = await fetchUnfulfilledOrders());
  } catch (error) {
    console.error("Nepodarilo sa načítať objednávky zo Shopify:", error);
    loadError =
      "Nepodarilo sa načítať objednávky zo Shopify. Skontroluj internetové pripojenie alebo to skús o chvíľu znova.";
  }

  // Ak sa zistenie nepodarí, radšej to nezobrazíme vôbec (bezpečný predvolený stav),
  // než aby appka omylom označila objednávky s potlačou ako "Bez potlače".
  let orderNumbersWithDesigns: Set<string> | null = null;
  if (!loadError) {
    try {
      orderNumbersWithDesigns = await fetchOrderNumbersWithDesigns(
        orders.map((order) => order.orderNumber.replace("#", ""))
      );
    } catch (error) {
      console.error("Nepodarilo sa zistiť, ktoré objednávky majú potlač v Zakeke:", error);
    }
  }

  // Prefetch: predohrejeme cache (viď lib/cache.ts, TTL ~3 min) pre detail objednávok,
  // ktoré majú potlač, aby bol prechod na detail rýchly. Zámerne BEZ await — odskúšali
  // sme to aj s await a keď appka čakala na ~15-19 paralelných GraphQL dopytov na mockupy,
  // homepage sa spomalila z ~1s na 13s. Takto beží na pozadí; ak sa runtime ukončí skôr,
  // než dobehne, jednoducho sa nič neprehreje (bez dopadu na to, čo vidí používateľ).
  if (orderNumbersWithDesigns) {
    for (const orderNumber of orderNumbersWithDesigns) {
      fetchOrderDesigns(orderNumber).catch((error) => {
        console.error(`Prefetch dizajnov pre objednávku ${orderNumber} zlyhal:`, error);
      });
    }
  }

  function getSkuLabel(order: ShopifyOrder): string {
    const bareNumber = order.orderNumber.replace("#", "");
    if (orderNumbersWithDesigns && !orderNumbersWithDesigns.has(bareNumber)) {
      return "Bez potlače";
    }
    return `${order.lineItems.length} SKU · ${getTotalQuantity(order)} ks`;
  }

  const sapSnapshot = await sapSnapshotPromise;
  const sapAge = sapSnapshot ? formatSapAge(sapSnapshot.syncedAt) : null;

  // Triedenie/vyhľadávanie sa rieši na klientovi (rádovo desiatky objednávok, ďalší
  // request na server by bol zbytočný) — sem sa preto pripraví len obyčajné,
  // serializovateľné pole (žiadne funkcie/Set), ktoré prevezme klientský komponent.
  const orderRows: OrderRow[] = orders.map((order) => {
    const bareNumber = order.orderNumber.replace("#", "");
    const zls = sapSnapshot?.byOrderName[order.orderNumber] ?? [];
    return {
      orderNumber: order.orderNumber,
      orderNumberValue: Number(bareNumber),
      href: `/orders/${bareNumber}`,
      createdAt: order.createdAt,
      customerName: order.customerName,
      skuLabel: getSkuLabel(order),
      zlLabel: formatZlShortList(zls.map((zl) => zl.docNum)),
      // Dopravca zo SAP, ak má objednávka ZL (viac rôznych dopravcov → viac
      // badge), inak podľa Shopify tagov (docs/SAP-INTEGRATION.md §10.2).
      // Bez pobočky Packety — v zozname stačí "Packeta", konkrétnu pobočku
      // vidno až v detaile objednávky (kde je aj poznámka/adresa výdajného
      // miesta, ktoré potvrdzujú, že ide o správnu pobočku).
      carriers:
        zls.length > 0
          ? sapCarrierGroups(zls).map(({ key, label }) => ({ key, label }))
          : [getShopifyCarrierBadge(order.tags)],
      sapDone: hasSapProcessed(order.tags),
      deliveryDeadline: order.deliveryDeadline,
      overdue: isOverdue(order.deliveryDeadline),
    };
  });

  return (
    <>
      <div className="page-header-row">
        <h2 className="page-title">
          Nevybavené objednávky{loadError ? "" : ` (${orders.length})`}
        </h2>
        <span className="page-header-meta">
          <span className="current-date">{formatSlovakDayDate()}</span>
          {/* Vek SAP dát (§10.4) — počíta sa na serveri pri renderi, bez snapshotu nič. */}
          {sapAge && (
            <span className={`sap-age${sapAge.stale ? " sap-age--stale" : ""}`}>{sapAge.text}</span>
          )}
        </span>
      </div>

      {loadError && <div className="error-banner">{loadError}</div>}

      {/* Zoznam sa načítava bez stránkovania (SPEC.md §3.1) — zoradený od
          najstaršej, takže pri prekročení limitu chýbajú tie najnovšie. */}
      {!loadError && hasMoreOrders && (
        <p className="list-limit-note">
          Zobrazených je {UNFULFILLED_ORDERS_LIMIT} najstarších objednávok, v Shopify
          ich je viac — novšie sa nenačítali.
        </p>
      )}

      {!loadError && orders.length === 0 && (
        <p className="empty-state">Žiadne nevybavené objednávky.</p>
      )}

      {!loadError && orders.length > 0 && <OrdersList orders={orderRows} />}
    </>
  );
}
