const STORE_KEY = "orders";
const STATUS_ORDERED = "ordered";
const STATUS_RECEIVING = "receiving";
const STATUS_DELIVERED = "delivered";
const MAX_OPEN_ORDERS = 80;
const MAX_ORDERS = 200;
const MAX_CONSUMABLE_ID = 100;
const MAX_NAME = 120;
const MAX_UNIT = 24;
const MAX_SUPPLIER = 120;
const MAX_NOTE = 240;
const MAX_QUANTITY = 1000000;
const MAX_PRICE_CENTS = 100000000;
const MAX_STORE_CHARS = 230000;
const STATUS_RANK = { [STATUS_RECEIVING]: 0, [STATUS_ORDERED]: 1, [STATUS_DELIVERED]: 2 };

export default function activate(api) {
  const fail = (ctx, status, error) => ctx.json({ error }, status);
  const userName = (user) => user?.display_name || user?.username || "Unbekannt";
  const parseList = (value) => {
    try {
      const parsed = typeof value === "string" ? JSON.parse(value || "[]") : value;
      return Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === "string") : [];
    } catch {
      return [];
    }
  };
  // Mirrors the core permission check for roles that the plugin can see:
  // inventory.manage is granted by staff/admin defaults, explicit permissions
  // and denied_permissions, while admin always keeps access.
  const canManage = (user) => {
    if (!user) return false;
    if (user.role === "admin") return true;
    if (parseList(user.denied_permissions).includes("inventory.manage")) return false;
    if (user.role === "staff") return true;
    return parseList(user.permissions).includes("inventory.manage");
  };
  const requireManager = (ctx) => {
    if (canManage(ctx.user)) return null;
    return fail(ctx, 403, "Fehlende Berechtigung: inventory.manage");
  };
  const viewerInfo = (user) => ({
    id: user.id,
    username: user.username,
    display_name: userName(user),
    role: user.role,
    can_manage: canManage(user),
  });

  const normalizeStatus = (status) =>
    status === STATUS_DELIVERED ? STATUS_DELIVERED : status === STATUS_RECEIVING ? STATUS_RECEIVING : STATUS_ORDERED;

  const readOrders = () => {
    const raw = api.store.get(STORE_KEY, []);
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((order) => order && typeof order.id === "string" && typeof order.consumable_id === "string")
      .map((order) => {
        const status = normalizeStatus(order.status);
        const price = Number(order.price_cents);
        const quantity = Number(order.quantity);
        return {
          id: order.id,
          consumable_id: order.consumable_id.slice(0, MAX_CONSUMABLE_ID),
          name: String(order.name || "").slice(0, MAX_NAME) || "Unbekannter Artikel",
          unit: String(order.unit || "").slice(0, MAX_UNIT) || "Stück",
          supplier: String(order.supplier || "").slice(0, MAX_SUPPLIER),
          price_cents: Number.isFinite(price) ? Math.max(0, Math.min(MAX_PRICE_CENTS, Math.trunc(price))) : 0,
          quantity: Number.isFinite(quantity) ? Math.max(1, Math.min(MAX_QUANTITY, Math.trunc(quantity))) : 1,
          note: String(order.note || "").slice(0, MAX_NOTE),
          status,
          ordered_by: typeof order.ordered_by === "string" ? order.ordered_by : null,
          ordered_by_name: String(order.ordered_by_name || "").slice(0, MAX_NAME),
          ordered_at: Number(order.ordered_at) || 0,
          delivery_by: typeof order.delivery_by === "string" ? order.delivery_by : null,
          delivery_by_name: order.delivery_by_name ? String(order.delivery_by_name).slice(0, MAX_NAME) : null,
          delivery_started_at: status === STATUS_ORDERED ? null : Number(order.delivery_started_at) || null,
          delivered_by: typeof order.delivered_by === "string" ? order.delivered_by : null,
          delivered_by_name: order.delivered_by_name ? String(order.delivered_by_name).slice(0, MAX_NAME) : null,
          delivered_at: status === STATUS_DELIVERED ? Number(order.delivered_at) || null : null,
        };
      });
  };

  const persist = (orders) => {
    if (JSON.stringify(orders).length > MAX_STORE_CHARS) return false;
    api.store.set(STORE_KEY, orders);
    return true;
  };

  const sortOrders = (orders) =>
    orders.sort((a, b) => {
      const rank = STATUS_RANK[a.status] - STATUS_RANK[b.status];
      if (rank) return rank;
      if (a.status === STATUS_RECEIVING) return (a.delivery_started_at || 0) - (b.delivery_started_at || 0);
      if (a.status === STATUS_ORDERED) return a.ordered_at - b.ordered_at || a.name.localeCompare(b.name);
      return (b.delivered_at || 0) - (a.delivered_at || 0);
    });

  const oldestDelivered = (orders) =>
    [...orders]
      .filter((order) => order.status === STATUS_DELIVERED)
      .sort((a, b) => (a.delivered_at || a.ordered_at || 0) - (b.delivered_at || b.ordered_at || 0))[0] || null;

  api.get("/orders", (ctx) => {
    const orders = sortOrders(readOrders());
    const open = orders.filter((order) => order.status !== STATUS_DELIVERED);
    const delivered = orders.filter((order) => order.status === STATUS_DELIVERED);
    return ctx.json({
      orders,
      viewer: viewerInfo(ctx.user),
      stats: { open: open.length, delivered: delivered.length },
      limits: {
        max_open: MAX_OPEN_ORDERS,
        max_orders: MAX_ORDERS,
        max_note: MAX_NOTE,
        max_quantity: MAX_QUANTITY,
      },
    });
  });

  api.post("/orders", async (ctx) => {
    const denied = requireManager(ctx);
    if (denied) return denied;
    const body = await ctx.body();
    const consumableId = String(body?.consumable_id ?? "").trim();
    if (!consumableId) return fail(ctx, 400, "Bitte einen Artikel auswählen.");
    if (consumableId.length > MAX_CONSUMABLE_ID || !/^[A-Za-z0-9._:-]+$/.test(consumableId)) {
      return fail(ctx, 400, "Die Artikel-Kennung ist ungültig.");
    }

    const name = String(body?.name ?? "").trim();
    if (!name) return fail(ctx, 400, "Bitte einen Artikelnamen übergeben.");
    if (name.length > MAX_NAME) return fail(ctx, 400, `Der Artikelname darf höchstens ${MAX_NAME} Zeichen enthalten.`);

    const unit = String(body?.unit ?? "").trim() || "Stück";
    if (unit.length > MAX_UNIT) return fail(ctx, 400, `Die Einheit darf höchstens ${MAX_UNIT} Zeichen enthalten.`);

    const supplier = String(body?.supplier ?? "").trim();
    if (supplier.length > MAX_SUPPLIER) {
      return fail(ctx, 400, `Der Lieferant darf höchstens ${MAX_SUPPLIER} Zeichen enthalten.`);
    }

    const note = String(body?.note ?? "").trim();
    if (note.length > MAX_NOTE) return fail(ctx, 400, `Die Notiz darf höchstens ${MAX_NOTE} Zeichen enthalten.`);

    const rawPrice = body?.price_cents;
    const priceCents = rawPrice === undefined || rawPrice === null || rawPrice === "" ? 0 : Number(rawPrice);
    if (!Number.isInteger(priceCents) || priceCents < 0 || priceCents > MAX_PRICE_CENTS) {
      return fail(ctx, 400, "Der Preis ist ungültig.");
    }

    const quantity = Number(body?.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
      return fail(ctx, 400, `Bitte eine ganze Menge zwischen 1 und ${MAX_QUANTITY} eingeben.`);
    }

    let orders = readOrders();
    if (orders.some((order) => order.status !== STATUS_DELIVERED && order.consumable_id === consumableId)) {
      return fail(ctx, 409, "Für diesen Artikel gibt es bereits eine offene Bestellung.");
    }
    if (orders.filter((order) => order.status !== STATUS_DELIVERED).length >= MAX_OPEN_ORDERS) {
      return fail(
        ctx,
        409,
        `Es gibt bereits ${MAX_OPEN_ORDERS} offene Bestellungen. Bitte zuerst Bestellungen stornieren oder als geliefert buchen.`
      );
    }
    while (orders.length >= MAX_ORDERS) {
      const oldest = oldestDelivered(orders);
      if (!oldest) {
        return fail(ctx, 409, "Es gibt bereits zu viele Bestellungen. Bitte zuerst erledigte Bestellungen löschen.");
      }
      orders = orders.filter((order) => order.id !== oldest.id);
    }

    const order = {
      id: crypto.randomUUID(),
      consumable_id: consumableId,
      name,
      unit,
      supplier,
      price_cents: priceCents,
      quantity,
      note,
      status: STATUS_ORDERED,
      ordered_by: ctx.user.id,
      ordered_by_name: userName(ctx.user),
      ordered_at: Date.now(),
      delivery_by: null,
      delivery_by_name: null,
      delivery_started_at: null,
      delivered_by: null,
      delivered_by_name: null,
      delivered_at: null,
    };
    orders.push(order);
    while (!persist(orders)) {
      const oldest = oldestDelivered(orders);
      if (!oldest || oldest.id === order.id) {
        return fail(ctx, 413, "Der Bestellspeicher ist voll. Bitte zuerst erledigte Bestellungen löschen.");
      }
      orders = orders.filter((entry) => entry.id !== oldest.id);
    }
    api.changed();
    api.log("info", "consumable order created", {
      id: order.id,
      consumable_id: order.consumable_id,
      quantity: order.quantity,
      by: ctx.user.username,
    });
    return ctx.json({ ok: true, order }, 201);
  });

  api.post("/orders/:id/receiving", (ctx) => {
    const denied = requireManager(ctx);
    if (denied) return denied;
    const orders = readOrders();
    const order = orders.find((entry) => entry.id === ctx.params.id);
    if (!order) return fail(ctx, 404, "Bestellung nicht gefunden.");
    if (order.status === STATUS_DELIVERED) return fail(ctx, 409, "Diese Bestellung ist bereits als geliefert markiert.");
    if (order.status === STATUS_RECEIVING) return fail(ctx, 409, "Diese Bestellung wird bereits gebucht.");
    order.status = STATUS_RECEIVING;
    order.delivery_by = ctx.user.id;
    order.delivery_by_name = userName(ctx.user);
    order.delivery_started_at = Date.now();
    if (!persist(orders)) return fail(ctx, 413, "Die Änderung konnte nicht gespeichert werden.");
    api.changed();
    api.log("info", "consumable order receiving started", {
      id: order.id,
      consumable_id: order.consumable_id,
      quantity: order.quantity,
      by: ctx.user.username,
    });
    return ctx.json({ ok: true, order });
  });

  api.post("/orders/:id/release", (ctx) => {
    const denied = requireManager(ctx);
    if (denied) return denied;
    const orders = readOrders();
    const order = orders.find((entry) => entry.id === ctx.params.id);
    if (!order) return fail(ctx, 404, "Bestellung nicht gefunden.");
    if (order.status === STATUS_DELIVERED) return fail(ctx, 409, "Diese Bestellung ist bereits als geliefert markiert.");
    if (order.status !== STATUS_RECEIVING) return fail(ctx, 409, "Diese Bestellung befindet sich nicht in der Buchung.");
    order.status = STATUS_ORDERED;
    order.delivery_by = null;
    order.delivery_by_name = null;
    order.delivery_started_at = null;
    if (!persist(orders)) return fail(ctx, 413, "Die Änderung konnte nicht gespeichert werden.");
    api.changed();
    api.log("info", "consumable order receiving released", { id: order.id, by: ctx.user.username });
    return ctx.json({ ok: true, order });
  });

  api.post("/orders/:id/received", (ctx) => {
    const denied = requireManager(ctx);
    if (denied) return denied;
    const orders = readOrders();
    const order = orders.find((entry) => entry.id === ctx.params.id);
    if (!order) return fail(ctx, 404, "Bestellung nicht gefunden.");
    if (order.status === STATUS_DELIVERED) return fail(ctx, 409, "Diese Bestellung ist bereits als geliefert markiert.");
    if (order.status !== STATUS_RECEIVING) {
      return fail(ctx, 409, "Bitte die Lieferbuchung zuerst starten, damit der Bestand genau einmal erhöht wird.");
    }
    order.status = STATUS_DELIVERED;
    order.delivered_by = ctx.user.id;
    order.delivered_by_name = userName(ctx.user);
    order.delivered_at = Date.now();
    if (!persist(orders)) return fail(ctx, 413, "Die Änderung konnte nicht gespeichert werden.");
    api.changed();
    api.log("info", "consumable order received", {
      id: order.id,
      consumable_id: order.consumable_id,
      quantity: order.quantity,
      by: ctx.user.username,
    });
    return ctx.json({ ok: true, order });
  });

  api.del("/orders/:id", (ctx) => {
    const denied = requireManager(ctx);
    if (denied) return denied;
    const orders = readOrders();
    const order = orders.find((entry) => entry.id === ctx.params.id);
    if (!order) return fail(ctx, 404, "Bestellung nicht gefunden.");
    if (order.status === STATUS_RECEIVING) {
      return fail(ctx, 409, "Bitte die laufende Buchung zuerst abschließen oder abbrechen.");
    }
    const next = orders.filter((entry) => entry.id !== order.id);
    if (!persist(next)) return fail(ctx, 413, "Die Änderung konnte nicht gespeichert werden.");
    api.changed();
    api.log("info", "consumable order deleted", { id: order.id, status: order.status, by: ctx.user.username });
    return ctx.json({ ok: true });
  });

  api.post("/orders/clear-delivered", (ctx) => {
    const denied = requireManager(ctx);
    if (denied) return denied;
    const orders = readOrders();
    const next = orders.filter((order) => order.status !== STATUS_DELIVERED);
    const removed = orders.length - next.length;
    if (removed) {
      if (!persist(next)) return fail(ctx, 413, "Die Änderung konnte nicht gespeichert werden.");
      api.changed();
      api.log("info", "consumable orders cleared", { removed, by: ctx.user.username });
    }
    return ctx.json({ ok: true, removed });
  });
}
