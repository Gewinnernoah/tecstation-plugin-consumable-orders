export default function register(host) {
  const esc = host.esc;
  const MAX_NOTE = 240;
  const MAX_QUANTITY = 1000000;

  const asNumber = (value, fallback = 0) => {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : fallback;
  };
  const formatDateTime = (value) => {
    const numeric = asNumber(value);
    if (numeric <= 0) return "—";
    try {
      return new Intl.DateTimeFormat("de-DE", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(numeric));
    } catch {
      return "—";
    }
  };
  const formatEuro = (cents) => {
    const amount = Math.max(0, asNumber(cents)) / 100;
    try {
      return new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" }).format(amount);
    } catch {
      return `${amount.toFixed(2)} €`;
    }
  };
  const isLow = (item) => Boolean(item?.low);
  const unitOf = (item) => item?.unit || "Stück";
  const suggestedQuantity = (item) => {
    const suggested = Math.trunc(asNumber(item?.suggested_order));
    if (suggested > 0) return suggested;
    const reorder = Math.trunc(asNumber(item?.reorder_qty));
    if (reorder > 0) return reorder;
    return 1;
  };
  const lineValueCents = (item, quantity) =>
    Math.max(0, Math.round(asNumber(item?.price_cents) * Math.max(0, asNumber(quantity, 1))));
  const orderValueCents = (order) =>
    Math.max(0, Math.round(Math.max(0, asNumber(order?.quantity)) * Math.max(0, asNumber(order?.price_cents))));

  const itemHintText = (item) => {
    if (!item) return "";
    const unit = unitOf(item);
    const parts = [`Bestand: ${asNumber(item.qty)} ${unit}`, `Mindestbestand: ${asNumber(item.min_qty)} ${unit}`];
    if (asNumber(item.suggested_order) > 0) parts.push(`Vorschlag: ${asNumber(item.suggested_order)} ${unit}`);
    if (item.supplier) parts.push(`Lieferant: ${item.supplier}`);
    if (asNumber(item.price_cents) > 0) parts.push(`Preis: ${formatEuro(item.price_cents)} / ${unit}`);
    return parts.join(" · ");
  };
  const costHintText = (item, quantity) => {
    if (!item) return "";
    if (asNumber(item.price_cents) <= 0) return "Kein Einzelpreis hinterlegt.";
    return `Geschätzter Bestellwert: ${formatEuro(lineValueCents(item, quantity))} (${formatEuro(item.price_cents)} / ${unitOf(item)})`;
  };
  const statCard = (label, value, badgeText, tone) => `<div class="card"><div class="card-body">
    <div class="faint tiny" style="text-transform:uppercase;letter-spacing:.06em">${esc(label)}</div>
    <div class="row" style="align-items:center;gap:8px;margin-top:6px;flex-wrap:wrap">
      <span style="font-size:26px;font-weight:700;line-height:1">${esc(value)}</span>
      ${tone ? `<span class="badge badge--${tone}">${esc(badgeText)}</span>` : badgeText ? `<span class="faint tiny">${esc(badgeText)}</span>` : ""}
    </div>
  </div></div>`;
  const readJsonResponse = async (response, fallbackMessage) => {
    const type = response.headers?.get?.("content-type") || "";
    let payload = null;
    if (type.includes("application/json")) {
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
    }
    if (!response.ok) throw new Error(payload?.error || fallbackMessage);
    return payload;
  };
  const errorMessage = async (response, fallbackMessage) => {
    const type = response.headers?.get?.("content-type") || "";
    if (!type.includes("application/json")) return fallbackMessage;
    try {
      const payload = await response.json();
      return String(payload?.error || fallbackMessage);
    } catch {
      return fallbackMessage;
    }
  };
  const confirmAction = (message) => {
    if (typeof window !== "undefined" && typeof window.confirm === "function") return window.confirm(message);
    return true;
  };

  const buildViewModel = (data) => {
    const consumables = (Array.isArray(data?.consumables) ? data.consumables : []).filter(
      (item) => item && item.id && item.active !== 0
    );
    const orders = Array.isArray(data?.orders) ? data.orders : [];
    const openOrders = orders.filter((order) => order.status !== "delivered");
    const deliveredOrders = orders.filter((order) => order.status === "delivered");
    const openByItem = new Map();
    for (const order of openOrders) {
      if (!openByItem.has(String(order.consumable_id))) openByItem.set(String(order.consumable_id), order);
    }
    const liveById = new Map(consumables.map((item) => [String(item.id), item]));
    return {
      consumables,
      orders,
      openOrders,
      deliveredOrders,
      openByItem,
      liveById,
      lowItems: consumables.filter(isLow),
      canManage: Boolean(data?.viewer?.can_manage),
    };
  };

  host.registerNav({ label: "Nachbestellungen", icon: "box" });
  host.registerPage({
    title: "Nachbestellungen",
    refreshOn: ["consumables", "inventory", "plugin:consumable-orders"],
    async load(ctx) {
      const options = {
        credentials: "same-origin",
        cache: "no-store",
        headers: { accept: "application/json" },
        signal: ctx?.signal,
      };
      const [orderData, stockResponse] = await Promise.all([
        host.api.get("/orders"),
        fetch("/api/inventory/consumables", options),
      ]);
      const stockData = await readJsonResponse(
        stockResponse,
        "Die Verbrauchsmaterialien konnten nicht geladen werden."
      );
      return {
        orders: Array.isArray(orderData?.orders) ? orderData.orders : [],
        viewer: orderData?.viewer || { can_manage: false },
        consumables: Array.isArray(stockData?.consumables) ? stockData.consumables : [],
      };
    },
    render(data) {
      const { consumables, openOrders, deliveredOrders, openByItem, liveById, lowItems, canManage } =
        buildViewModel(data);
      const orderable = consumables
        .filter((item) => !openByItem.has(String(item.id)))
        .sort(
          (a, b) =>
            Number(isLow(b)) - Number(isLow(a)) ||
            String(a.name || "").localeCompare(String(b.name || ""), "de")
        );
      const defaultItem = orderable[0] || null;
      const defaultQty = defaultItem ? suggestedQuantity(defaultItem) : 1;
      const openValueCents = openOrders.reduce((sum, order) => sum + orderValueCents(order), 0);

      const lowRows = lowItems
        .map((item) => {
          const open = openByItem.get(String(item.id));
          const unit = unitOf(item);
          const suggestion = asNumber(item.suggested_order) > 0 ? asNumber(item.suggested_order) : suggestedQuantity(item);
          const action = open
            ? open.status === "receiving"
              ? `<span class="badge badge--warn">Wird gebucht: ${esc(open.quantity)} ${esc(open.unit || unit)}</span>`
              : `<span class="badge badge--info">Bestellt: ${esc(open.quantity)} ${esc(open.unit || unit)}</span>`
            : canManage
              ? `<button class="btn btn--sm btn--soft" type="button" data-reorder-pick="${esc(item.id)}">Bestellen</button>`
              : `<span class="faint small">—</span>`;
          return `<tr>
            <td><div class="cell-main">${esc(item.name)}</div>${item.storage_label ? `<div class="cell-sub">${esc(item.storage_label)}</div>` : ""}</td>
            <td class="num danger-text"><b>${esc(item.qty)}</b> ${esc(unit)}</td>
            <td class="num">${esc(item.min_qty)}</td>
            <td class="num">${esc(suggestion)} ${esc(unit)}</td>
            <td class="cell-sub">${esc(item.supplier || "—")}</td>
            <td class="right">${action}</td>
          </tr>`;
        })
        .join("");

      const lowCardBody = lowItems.length
        ? `<div class="table-wrap"><table class="table table-compact">
            <thead><tr><th>Artikel</th><th class="num">Bestand</th><th class="num">Mindestbestand</th><th class="num">Vorschlag</th><th>Lieferant</th><th></th></tr></thead>
            <tbody>${lowRows}</tbody>
          </table></div>`
        : consumables.length
          ? `<div class="empty"><p class="faint">Alle Verbrauchsmaterialien sind über dem Mindestbestand.</p></div>`
          : `<div class="empty">
              <p class="faint">Noch kein Verbrauchsmaterial erfasst. Legen Sie zuerst Artikel im Inventar an.</p>
              <a class="btn btn--sm btn--soft" href="#/inventory?tab=consumables">Verbrauchsmaterial öffnen</a>
            </div>`;

      const createCard = !canManage || !consumables.length
        ? ""
        : orderable.length
          ? `<div class="card" id="reorder-create-card">
              <div class="card-head"><h3>Neue Bestellung</h3><span class="grow"></span><span class="faint tiny">Eine offene Bestellung pro Artikel</span></div>
              <div class="card-body">
                <form id="reorder-create-form" class="form-grid">
                  <div class="field span-2">
                    <label for="reorder-item">Artikel</label>
                    <select class="select" id="reorder-item" required>
                      ${orderable
                        .map(
                          (item) =>
                            `<option value="${esc(item.id)}"${item.id === defaultItem.id ? " selected" : ""}>${esc(item.name)} · Bestand ${esc(item.qty)} ${esc(unitOf(item))}${isLow(item) ? " · unter Mindestbestand" : ""}</option>`
                        )
                        .join("")}
                    </select>
                    <div class="hint" id="reorder-item-hint">${esc(itemHintText(defaultItem))}</div>
                  </div>
                  <div class="field">
                    <label for="reorder-qty">Menge</label>
                    <input class="input" id="reorder-qty" type="number" min="1" max="${MAX_QUANTITY}" step="1" value="${esc(defaultQty)}" required />
                  </div>
                  <div class="field">
                    <label for="reorder-note">Notiz <span class="faint tiny">(optional)</span></label>
                    <input class="input" id="reorder-note" maxlength="${MAX_NOTE}" placeholder="z. B. bei Sammelbestellung mitbestellen" />
                  </div>
                  <div class="field span-all row between" style="gap:10px;align-items:center;flex-wrap:wrap">
                    <div class="faint small" id="reorder-cost-hint">${esc(costHintText(defaultItem, defaultQty))}</div>
                    <button class="btn btn--primary" type="submit">Bestellung anlegen</button>
                  </div>
                </form>
              </div>
            </div>`
          : `<div class="card"><div class="card-body"><div class="note"><div>Für alle Artikel gibt es bereits eine offene Bestellung. Buchen Sie eine Lieferung oder stornieren Sie eine Bestellung, um erneut zu bestellen.</div></div></div></div>`;

      const openRows = openOrders
        .map((order) => {
          const live = liveById.get(String(order.consumable_id));
          const name = live?.name || order.name || "Unbekannter Artikel";
          const unit = order.unit || live?.unit || "Stück";
          const receiving = order.status === "receiving";
          const stockLine = live
            ? `Bestand: ${asNumber(live.qty)} ${live.unit || unit}${isLow(live) ? " · unter Mindestbestand" : ""}`
            : "Artikel im Inventar nicht gefunden";
          const supplier = order.supplier || live?.supplier || "—";
          const value = orderValueCents(order);
          const actions = receiving
            ? `<button class="btn btn--sm btn--primary" type="button" data-reorder-complete="${esc(order.id)}">Als geliefert abschließen</button>
               <button class="btn btn--sm btn--ghost" type="button" data-reorder-release="${esc(order.id)}">Buchung abbrechen</button>`
            : `<button class="btn btn--sm btn--primary" type="button" data-reorder-receive="${esc(order.id)}">Geliefert buchen</button>
               <button class="btn btn--sm btn--ghost" type="button" data-reorder-cancel="${esc(order.id)}">Stornieren</button>`;
          const actionCell = canManage
            ? `<td class="right"><div class="row" style="gap:6px;justify-content:flex-end;flex-wrap:wrap">${actions}</div></td>`
            : `<td class="right">${receiving ? `<span class="badge badge--warn">Wird gebucht</span>` : ""}</td>`;
          return `<tr>
            <td><div class="cell-main">${esc(name)}${receiving ? ` <span class="badge badge--warn">Wird gebucht</span>` : ""}</div><div class="cell-sub">${esc(stockLine)}</div>${receiving ? `<div class="cell-sub">Buchung gestartet: ${esc(order.delivery_by_name || "Unbekannt")} · ${esc(formatDateTime(order.delivery_started_at))}</div>` : ""}</td>
            <td class="num"><b>${esc(order.quantity)}</b> ${esc(unit)}</td>
            <td>${esc(supplier)}${value > 0 ? `<div class="cell-sub">${esc(formatEuro(value))}</div>` : ""}</td>
            <td class="small" style="overflow-wrap:anywhere">${esc(order.note || "—")}</td>
            <td class="cell-sub">${esc(order.ordered_by_name || "Unbekannt")}<div class="faint tiny">${esc(formatDateTime(order.ordered_at))}</div></td>
            ${actionCell}
          </tr>`;
        })
        .join("");

      const deliveredRows = deliveredOrders
        .map((order) => {
          const live = liveById.get(String(order.consumable_id));
          const name = live?.name || order.name || "Unbekannter Artikel";
          const value = orderValueCents(order);
          return `<tr>
            <td><div class="cell-main">${esc(name)}</div>${live ? `<div class="cell-sub">Bestand jetzt: ${esc(live.qty)} ${esc(live.unit || order.unit || "Stück")}</div>` : `<div class="cell-sub">${esc("Artikel im Inventar nicht gefunden")}</div>`}</td>
            <td class="num"><b>${esc(order.quantity)}</b> ${esc(order.unit || "Stück")}</td>
            <td class="cell-sub">${esc(order.supplier || "—")}</td>
            <td class="num">${value > 0 ? esc(formatEuro(value)) : "—"}</td>
            <td class="cell-sub">${esc(order.delivered_by_name || "Unbekannt")}<div class="faint tiny">${esc(formatDateTime(order.delivered_at))}</div></td>
          </tr>`;
        })
        .join("");

      return `<div class="page" id="consumable-orders-page">
        <div class="page-head">
          <div class="page-head-main">
            <div class="page-title">Nachbestellungen</div>
            <div class="page-sub">Verbrauchsmaterial unter Mindestbestand bestellen, offene Bestellungen verfolgen und gelieferte Ware direkt im Bestand buchen.</div>
          </div>
          <div class="page-actions">
            <a class="btn btn--soft" href="#/inventory?tab=consumables">Verbrauchsmaterial</a>
            <button class="btn btn--soft" type="button" id="reorder-refresh">Aktualisieren</button>
          </div>
        </div>

        ${canManage
          ? ""
          : `<div class="note"><div>Nur zur Ansicht. Zum Bestellen, Buchen und Stornieren wird die Berechtigung „Inventar und Verbrauchsmaterial verwalten“ benötigt.</div></div>`}

        <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px">
          ${statCard("Unter Mindestbestand", lowItems.length, lowItems.length ? "Handlungsbedarf" : "erledigt", lowItems.length ? "warn" : "ok")}
          ${statCard("Offene Bestellungen", openOrders.length, openOrders.length ? "offen" : "keine offen", openOrders.length ? "info" : "ok")}
          ${statCard("Offener Bestellwert", formatEuro(openValueCents), "geschätzt", "")}
          ${statCard("Geliefert", deliveredOrders.length, deliveredOrders.length ? "erledigt" : "—", deliveredOrders.length ? "ok" : "")}
        </div>

        <div class="card" id="reorder-low-card">
          <div class="card-head"><h3>Unter Mindestbestand</h3><span class="grow"></span><span class="faint tiny">${lowItems.length} Artikel</span></div>
          <div class="card-body card-body--flush">${lowCardBody}</div>
        </div>

        ${createCard}

        <div class="card" id="reorder-open-card">
          <div class="card-head"><h3>Offene Bestellungen</h3><span class="grow"></span><span class="faint tiny">${openOrders.length}</span></div>
          <div class="card-body card-body--flush">
            ${openOrders.length
              ? `<div class="table-wrap"><table class="table table-compact">
                  <thead><tr><th>Artikel</th><th class="num">Menge</th><th>Lieferant</th><th>Notiz</th><th>Bestellt</th><th></th></tr></thead>
                  <tbody>${openRows}</tbody>
                </table></div>`
              : `<div class="empty"><p class="faint">Keine offenen Bestellungen.</p></div>`}
          </div>
        </div>

        ${deliveredOrders.length
          ? `${canManage
              ? `<div class="row between" style="align-items:center;gap:10px;flex-wrap:wrap">
                  <div class="section-title">Erledigt <span class="faint tiny">${deliveredOrders.length}</span></div>
                  <button class="btn btn--sm btn--ghost" type="button" id="reorder-clear-delivered">Erledigte löschen</button>
                </div>`
              : `<div class="section-title">Erledigt <span class="faint tiny">${deliveredOrders.length}</span></div>`}
            <div class="card" id="reorder-delivered-card">
              <div class="card-body card-body--flush">
                <div class="table-wrap"><table class="table table-compact">
                  <thead><tr><th>Artikel</th><th class="num">Menge</th><th>Lieferant</th><th class="num">Wert</th><th>Geliefert</th></tr></thead>
                  <tbody>${deliveredRows}</tbody>
                </table></div>
              </div>
            </div>`
          : ""}
      </div>`;
    },
    mount(root, data, ctx) {
      const page = root.querySelector("#consumable-orders-page");
      if (!page) return undefined;
      const { consumables, openOrders, liveById } = buildViewModel(data);
      const closestFromEvent = (event, selector) => {
        const target = event?.target;
        return target && typeof target.closest === "function" ? target.closest(selector) : null;
      };
      const selectedItem = () => {
        const id = String(page.querySelector("#reorder-item")?.value || "");
        return consumables.find((item) => String(item.id) === id) || null;
      };
      const updateHints = (resetQuantity) => {
        const item = selectedItem();
        const qtyEl = page.querySelector("#reorder-qty");
        if (resetQuantity && item && qtyEl) qtyEl.value = String(suggestedQuantity(item));
        const quantity = asNumber(qtyEl?.value, 0);
        const itemHint = page.querySelector("#reorder-item-hint");
        if (itemHint && item) itemHint.textContent = itemHintText(item);
        const costHint = page.querySelector("#reorder-cost-hint");
        if (costHint && item) costHint.textContent = costHintText(item, quantity);
      };
      const onSubmit = async (event) => {
        const form = event?.target;
        if (!form || form.id !== "reorder-create-form") return;
        event.preventDefault();
        const item = selectedItem();
        if (!item) {
          host.toast("Bitte einen Artikel auswählen.", "warn");
          return;
        }
        const quantity = Number(page.querySelector("#reorder-qty")?.value);
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
          host.toast(`Bitte eine ganze Menge zwischen 1 und ${MAX_QUANTITY} eingeben.`, "warn");
          return;
        }
        const note = String(page.querySelector("#reorder-note")?.value || "").trim();
        if (note.length > MAX_NOTE) {
          host.toast(`Die Notiz darf höchstens ${MAX_NOTE} Zeichen enthalten.`, "warn");
          return;
        }
        const button = typeof form.querySelector === "function" ? form.querySelector('button[type="submit"]') : null;
        if (button) button.disabled = true;
        try {
          await host.api.post("/orders", {
            consumable_id: item.id,
            name: item.name,
            unit: unitOf(item),
            supplier: item.supplier || "",
            price_cents: asNumber(item.price_cents),
            quantity,
            note,
          });
          host.toast("Bestellung angelegt");
          ctx.refresh();
        } catch (error) {
          if (button) button.disabled = false;
          host.toast(error?.message || "Bestellung konnte nicht angelegt werden.", "error");
        }
      };
      const onChange = (event) => {
        if (closestFromEvent(event, "#reorder-item")) updateHints(true);
      };
      const onInput = (event) => {
        if (closestFromEvent(event, "#reorder-qty")) updateHints(false);
      };
      const onClick = async (event) => {
        const refreshButton = closestFromEvent(event, "#reorder-refresh");
        if (refreshButton) {
          ctx.refresh();
          return;
        }
        const pick = closestFromEvent(event, "[data-reorder-pick]");
        if (pick) {
          const id = pick.getAttribute("data-reorder-pick");
          const select = page.querySelector("#reorder-item");
          if (select) {
            select.value = id || "";
            updateHints(true);
            const qtyEl = page.querySelector("#reorder-qty");
            if (qtyEl && typeof qtyEl.focus === "function") qtyEl.focus();
            const formCard = page.querySelector("#reorder-create-card");
            if (formCard && typeof formCard.scrollIntoView === "function") {
              formCard.scrollIntoView({ behavior: "smooth", block: "center" });
            }
          }
          return;
        }
        const receiveButton = closestFromEvent(event, "[data-reorder-receive]");
        if (receiveButton) {
          const id = receiveButton.getAttribute("data-reorder-receive");
          const order = openOrders.find((entry) => entry.id === id);
          if (!order || order.status !== "ordered") return;
          const live = liveById.get(String(order.consumable_id));
          const itemName = live?.name || order.name || "Artikel";
          const unit = order.unit || live?.unit || "Stück";
          if (
            !confirmAction(
              `Bestellung über ${order.quantity} ${unit} ${itemName} als geliefert buchen? Der Bestand wird um ${order.quantity} ${unit} erhöht.`
            )
          ) {
            return;
          }
          receiveButton.disabled = true;
          try {
            await host.api.post(`/orders/${encodeURIComponent(order.id)}/receiving`, {});
          } catch (error) {
            receiveButton.disabled = false;
            host.toast(error?.message || "Buchung konnte nicht gestartet werden.", "error");
            ctx.refresh();
            return;
          }
          let response;
          try {
            response = await fetch(
              `/api/inventory/consumables/${encodeURIComponent(order.consumable_id)}/adjust`,
              {
                method: "POST",
                credentials: "same-origin",
                headers: { "content-type": "application/json", accept: "application/json" },
                body: JSON.stringify({ delta: order.quantity, reason: "Nachbestellung" }),
              }
            );
          } catch {
            host.toast(
              "Der Server ist nicht erreichbar. Die Bestellung bleibt zur Prüfung als „Wird gebucht“ markiert.",
              "error"
            );
            ctx.refresh();
            return;
          }
          if (!response.ok) {
            const message = await errorMessage(response, "Der Bestand konnte nicht aktualisiert werden.");
            if (response.status < 500) {
              try {
                await host.api.post(`/orders/${encodeURIComponent(order.id)}/release`, {});
              } catch {
                /* The recovery buttons remain available after refresh. */
              }
            }
            host.toast(message, "error");
            ctx.refresh();
            return;
          }
          try {
            await host.api.post(`/orders/${encodeURIComponent(order.id)}/received`, {});
          } catch (error) {
            host.toast(
              `Der Bestand wurde um ${order.quantity} ${unit} erhöht, aber die Bestellung konnte nicht als geliefert markiert werden. Bitte unter „Offene Bestellungen“ als geliefert abschließen.`,
              "error"
            );
            ctx.refresh();
            return;
          }
          host.toast(`Geliefert gebucht: Bestand um ${order.quantity} ${unit} erhöht`);
          ctx.refresh();
          return;
        }
        const completeButton = closestFromEvent(event, "[data-reorder-complete]");
        if (completeButton) {
          if (
            !confirmAction(
              "Buchung als geliefert abschließen? Bitte nur bestätigen, wenn der Bestand bereits erhöht wurde."
            )
          ) {
            return;
          }
          const id = completeButton.getAttribute("data-reorder-complete");
          completeButton.disabled = true;
          try {
            await host.api.post(`/orders/${encodeURIComponent(id)}/received`, {});
            host.toast("Bestellung als geliefert abgeschlossen");
            ctx.refresh();
          } catch (error) {
            completeButton.disabled = false;
            host.toast(error?.message || "Abschließen fehlgeschlagen.", "error");
            ctx.refresh();
          }
          return;
        }
        const releaseButton = closestFromEvent(event, "[data-reorder-release]");
        if (releaseButton) {
          if (
            !confirmAction(
              "Buchung abbrechen und Bestellung wieder öffnen? Der Bestand wird nicht verändert. Falls er bereits erhöht wurde, schließen Sie die Buchung stattdessen als geliefert ab."
            )
          ) {
            return;
          }
          const id = releaseButton.getAttribute("data-reorder-release");
          releaseButton.disabled = true;
          try {
            await host.api.post(`/orders/${encodeURIComponent(id)}/release`, {});
            host.toast("Buchung abgebrochen, Bestellung ist wieder offen");
            ctx.refresh();
          } catch (error) {
            releaseButton.disabled = false;
            host.toast(error?.message || "Buchung konnte nicht abgebrochen werden.", "error");
            ctx.refresh();
          }
          return;
        }
        const cancelButton = closestFromEvent(event, "[data-reorder-cancel]");
        if (cancelButton) {
          if (!confirmAction("Diese offene Bestellung stornieren? Der Bestand bleibt unverändert.")) return;
          const id = cancelButton.getAttribute("data-reorder-cancel");
          cancelButton.disabled = true;
          try {
            await host.api.del(`/orders/${encodeURIComponent(id)}`);
            host.toast("Bestellung storniert");
            ctx.refresh();
          } catch (error) {
            cancelButton.disabled = false;
            host.toast(error?.message || "Stornieren fehlgeschlagen.", "error");
          }
          return;
        }
        const clearButton = closestFromEvent(event, "#reorder-clear-delivered");
        if (clearButton) {
          if (!confirmAction("Alle erledigten Bestellungen löschen? Der Bestand bleibt unverändert.")) return;
          clearButton.disabled = true;
          try {
            const result = await host.api.post("/orders/clear-delivered", {});
            host.toast(`${Number(result?.removed) || 0} erledigte Bestellungen gelöscht`);
            ctx.refresh();
          } catch (error) {
            clearButton.disabled = false;
            host.toast(error?.message || "Löschen fehlgeschlagen.", "error");
          }
        }
      };
      page.addEventListener("submit", onSubmit);
      page.addEventListener("change", onChange);
      page.addEventListener("input", onInput);
      page.addEventListener("click", onClick);
      return () => {
        page.removeEventListener("submit", onSubmit);
        page.removeEventListener("change", onChange);
        page.removeEventListener("input", onInput);
        page.removeEventListener("click", onClick);
      };
    },
  });
}
