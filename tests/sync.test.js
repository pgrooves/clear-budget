/* Two phones, one document. SyncEngine decides what a save sends and how what
 * comes back is read; here a few lines stand in for the server and do to the
 * document exactly what Firestore does with each kind of write.
 */
const { SyncEngine: Sync, BudgetEngine: B, ImportEngine: I, Util } = require("./engine");
const { setToday, suite } = require("./harness");

const copy = x => JSON.parse(JSON.stringify(x));

function server(doc) {
  const state = { doc: copy(doc) };
  const at = (path, make) => {
    let o = state.doc;
    path.slice(0, -1).forEach(k => {
      if (o[k] === null || typeof o[k] !== "object" || Array.isArray(o[k])) { if (!make) return; o[k] = {}; }
      o = o[k];
    });
    return o;
  };
  state.write = plan => {
    plan.drop.forEach(({ field, rows }) => { state.doc[field] = (state.doc[field] || []).filter(x => !rows.some(r => Sync.same(r, x))); });
    plan.add.forEach(({ field, rows }) => {
      const list = state.doc[field] = (state.doc[field] || []).slice();
      rows.forEach(r => { if (!list.some(x => Sync.same(r, x))) list.push(copy(r)); });
    });
    plan.set.forEach(({ path, value }) => { at(path, true)[path[path.length - 1]] = copy(value); });
    plan.unset.forEach(path => { delete at(path, true)[path[path.length - 1]]; });
  };
  return state;
}
// A phone holds the document as it last arrived, and saves against that.
function phone(srv) {
  const p = { queue: [] };
  p.hear = () => { p.stored = copy(srv.doc); p.doc = Sync.tidy(p.stored); };
  p.save = patch => { p.queue.push(Sync.plan(p.doc, p.stored, patch)); };
  p.send = () => { p.queue.splice(0).forEach(srv.write); };
  p.change = change => p.save(B.changeTransactions(p.doc, change).patch);
  p.hear();
  return p;
}

module.exports = function run() {
  const t = suite("two phones — each save sends only what it changed");
  setToday("2026-08-20");
  let clock = 1000;
  const buy = (id, amount, o) => ({ id, date: "2026-08-20", month: "2026-08", amount, categoryId: "g", categoryType: "spending", note: id.toUpperCase(), paymentType: "cash", cardId: null, person: "ME", createdAt: ++clock, source: "manual", ...o });
  const base = o => ({
    currentMonth: "2026-08", settings: { tithePercent: 0, titheEnabled: false }, balanceChecks: [{ id: "a", date: "2026-08-19", amount: 5000, createdAt: 1 }],
    income: [], incomeLog: [], bills: [], billsPaid: {}, debts: [], creditCards: [], transactions: [],
    spendingCategories: [{ id: "g", label: "G", budgeted: 100 }, { id: "h", label: "H", budgeted: 100 }], ...o
  });
  const both = (doc, first, second) => {
    const srv = server(doc), a = phone(srv), b = phone(srv);
    first(a); second(b); a.send(); b.send(); a.hear(); b.hear();
    return { srv, a, b, doc: a.doc };
  };
  const amounts = d => d.transactions.map(x => x.amount).sort((x, y) => x - y).join();

  t.section("Neither phone has heard from the other");
  const two = base({ transactions: [buy("one", 1), buy("two", 2)] });
  t.is("a purchase logged on each", amounts(both(two, a => a.change({ add: [buy("x", 10)] }), b => b.change({ add: [buy("y", 20)] })).doc), "1,2,10,20");
  t.is("a purchase, then a delete saved later", amounts(both(two, a => a.change({ add: [buy("x", 10)] }), b => b.change({ remove: ["one"] })).doc), "2,10");
  t.is("a purchase, then an edit saved later", amounts(both(two, a => a.change({ add: [buy("x", 10)] }), b => b.change({ edit: [{ id: "one", amount: 5 }] })).doc), "2,5,10");
  t.is("a purchase, then the log cleared", amounts(both(two, a => a.change({ add: [buy("x", 10)] }), b => b.save({ transactions: [] })).doc), "10");
  const clash = both(two, a => a.change({ edit: [{ id: "one", amount: 5 }] }), b => b.change({ edit: [{ id: "one", amount: 7 }] }));
  t.is("one row edited on both keeps the later edit, once", amounts(clash.doc), "2,7");
  clash.a.change({ remove: ["one"] }); clash.a.send(); clash.a.hear();
  t.is("and deleting it deletes every version of it", amounts(clash.a.doc) + " / " + clash.srv.doc.transactions.length, "2 / 1");
  const tick = { paid: true, paidDate: "2026-08-20", amount: 5, createdAt: 5, txnId: null };
  const ticks = both(base({ billsPaid: { "2026-08": { z: tick } } }), a => a.save({ billsPaid: { "2026-08": { z: tick, r: tick } } }), b => b.save({ billsPaid: { "2026-08": { w: tick } } })).doc;
  t.is("one bill ticked on each, and one unticked", Object.keys(ticks.billsPaid["2026-08"]).sort().join(), "r,w");
  t.is("a first tick in a month from each", Object.keys(both(base(), a => a.save({ billsPaid: { "2026-08": { r: tick } } }), b => b.save({ billsPaid: { "2026-08": { w: tick } } })).doc.billsPaid["2026-08"]).sort().join(), "r,w");
  const cats = (d, id, budgeted) => ({ spendingCategories: d.spendingCategories.map(c => c.id === id ? { ...c, budgeted } : c) });
  const edited = both(base(), a => a.save(cats(a.doc, "g", 150)), b => b.save(cats(b.doc, "h", 170))).doc;
  t.is("two budget lines edited, still in their order", edited.spendingCategories.map(c => c.id + c.budgeted).join(), "g150,h170");
  t.is("the same paycheck ticked on both is received once", both(base(), a => a.save({ incomeLog: [{ id: "pay-1", amount: 5, createdAt: 1 }] }), b => b.save({ incomeLog: [{ id: "pay-1", amount: 5, createdAt: 2 }] })).doc.incomeLog.length, 1);

  t.section("Debts and cards");
  const card = base({ debts: [{ id: "d", label: "V", balance: 1000, balanceSet: 1000, balanceSetOn: "2026-08-01", balanceSetAt: 1, minimumPayment: 0, interestRate: 10, dueDateOfMonth: 9, cardId: "c" }], creditCards: [{ id: "c", label: "V", debtId: "d" }] });
  const charge = (id, n) => buy(id, n, { paymentType: "credit", cardId: "c" });
  t.eq("a card used on both owes for both", both(card, a => a.change({ add: [charge("x", 100)] }), b => b.change({ add: [charge("y", 50)] })).doc.debts[0].balance, 1150, 0.001);
  const rate = d => ({ debts: d.debts.map(x => ({ ...x, interestRate: 19 })) });
  const late = both(card, a => a.save(rate(a.doc)), b => b.change({ add: [charge("y", 50)] })).doc.debts[0];
  t.is("a purchase saved later leaves a new rate alone", late.interestRate + " " + late.balance, "19 1050");
  const typed = both(card, a => a.save({ debts: a.doc.debts.map(x => ({ ...x, balance: 700, balanceSet: 700, balanceSetOn: "2026-08-20", balanceSetAt: 500 })) }), b => b.save(rate(b.doc))).doc.debts[0];
  t.is("a balance typed on one stands when the other changes the rate", typed.interestRate + " " + typed.balance, "19 700");

  t.section("A purchase that arrives after its month was closed");
  const august = base({ transactions: [buy("one", 30, { date: "2026-08-20" })] });
  const srv = server(august), a = phone(srv), b = phone(srv);
  setToday("2026-08-31");
  a.change({ add: [buy("late", 25, { date: "2026-08-31" })] });
  setToday("2026-09-01");
  b.save(B.autoAdvancePatch(b.doc)); b.send(); a.send(); a.hear(); b.hear();
  t.eq("closed without it", b.doc.monthlyRollover["2026-09"].g, 70, 0.001);
  b.save(B.lateSpendingPatch(b.doc)); a.save(B.lateSpendingPatch(a.doc)); b.send(); a.send(); a.hear(); b.hear();
  t.eq("then moved down by it, once, though both phones noticed", b.doc.monthlyRollover["2026-09"].g, 45, 0.001);
  t.is("and settled", B.lateSpendingPatch(b.doc), null);
  b.change({ edit: [{ id: "one", amount: 20 }] }); b.send(); b.hear();
  t.eq("an ordinary edit to August still moves it", b.doc.monthlyRollover["2026-09"].g, 55, 0.001);
  t.is("and is not counted a second time", B.lateSpendingPatch(b.doc), null);
  const cleared = { ...b.doc, monthlyRollover: { "2026-09": {} }, transactions: b.doc.transactions.concat(buy("later", 5, { date: "2026-08-30" })) };
  t.is("a rollover you cleared stays cleared", (B.lateSpendingPatch(cleared).monthlyRollover || {})["2026-09"], undefined);
  setToday("2026-08-20");

  t.section("What a save looks like");
  const p = Sync.plan(Sync.tidy(two), two, B.changeTransactions(two, { add: [buy("n", 3)] }).patch);
  t.is("a plain purchase is an append and nothing else", JSON.stringify([p.drop, p.add.map(x => x.rows.length), p.set, p.unset]), "[[],[1],[],[]]");
  const none = Sync.plan(two, two, copy(two));
  t.is("saving what is already there sends nothing", none.drop.length + none.add.length + none.unset.length + none.set.filter(x => !Sync.same(two[x.path[0]], x.value)).length, 0);
  const old = { transactions: [{ amount: 1, date: "2026-08-01" }, { amount: 2, date: "2026-08-02" }] };
  t.is("rows from before ids go out as a whole list", Sync.plan(old, old, { transactions: old.transactions.slice(1) }).set.length, 1);
  t.is("a document with nothing to put right is left alone", JSON.stringify(Sync.tidy(two)), JSON.stringify(two));

  // Random work on two phones that sync now and then. Whatever order it lands
  // in, every purchase, delete and tick has to be there and both must agree.
  let bad = 0, runs = 0, seed = 7;
  const rnd = n => (seed = (seed * 48271) % 2147483647) % n;
  for (let r = 0; r < 400; r++) {
    const srv = server(card), ps = [phone(srv), phone(srv)], want = new Map(), wantTicks = new Set();
    let n = 0;
    for (let i = 0; i < 14; i++) {
      const me = ps[rnd(2)], other = ps[1 - ps.indexOf(me)], k = rnd(10);
      const mine = me.doc.transactions.filter(x => want.has(x.id) && !other.touched);
      if (k < 5) { const c = charge("t" + r + "-" + n++, 1 + rnd(90)); me.change({ add: [c] }); want.set(c.id, c.amount); }
      else if (k < 7 && mine.length) { const x = mine[rnd(mine.length)]; me.change({ remove: [x.id] }); want.delete(x.id); }
      else if (k === 7) { const key = "b" + n++; const m = { ...(me.doc.billsPaid["2026-08"] || {}), [key]: tick }; me.save({ billsPaid: { ...me.doc.billsPaid, "2026-08": m } }); wantTicks.add(key); }
      // A phone sees its own changes at once, before they are sent.
      const local = server(me.stored); me.queue.slice(-1).forEach(local.write); me.stored = local.doc; me.doc = Sync.tidy(local.doc);
      if (rnd(3) === 0) { me.send(); other.send(); ps.forEach(x => x.hear()); }
    }
    ps.forEach(x => x.send()); ps.forEach(x => x.hear());
    runs++;
    const d = ps[0].doc, sum = [...want.values()].reduce((x, y) => x + y, 0);
    if (JSON.stringify(ps[0].doc) !== JSON.stringify(ps[1].doc) || d.transactions.map(x => x.id).sort().join() !== [...want.keys()].sort().join() ||
      Object.keys(d.billsPaid["2026-08"] || {}).sort().join() !== [...wantTicks].sort().join() || Math.abs(d.debts[0].balance - 1000 - sum) > 0.001) bad++;
  }
  t.is(`${runs} random days on two phones, nothing lost and the card right`, bad, 0);

  t.section("Reading a bank file");
  const cell = (raw, want, bal) => t.eq(`"${raw}"${bal ? " as a balance" : ""}`, I.parseAmountCell(raw, bal), want, 0.0001);
  cell("12,50", 12.5); cell("-1.234,56", -1234.56); cell("(12,50)", -12.5); cell("1,234", 1234); cell("$1,234.56", 1234.56); cell("1'234.50", 1234.5); cell("1 234,56", 1234.56);
  cell("12.50 CR", -12.5); cell("12.50 DR", 12.5); cell("12.50 CR", 12.5, true); cell("50-", -50); cell("-50", -50);
  const today = new Date(2026, 7, 20);
  const day = (raw, want, first) => t.is(`"${raw}"${first ? ", day first" : ""}`, I.parseDate(raw, 2026, today, first), want);
  day("25/12/2026", "2026-12-25"); day("05/12/2026", "2026-05-12"); day("05/12/2026", "2026-12-05", true); day("02/30/2026", null); day("13/45/2026", null);
  day("08/06/2026 14:32", "2026-08-06"); day("2026-08-06T10:11:12.123Z", "2026-08-06"); day("AUGUST 6, 2026", "2026-08-06"); day("06-Aug-26", "2026-08-06"); day("8/6", "2026-08-06");
  t.is("one 25th settles the column", I.isDayFirst(["01/02/2026", "25/02/2026"]), true);
  t.is("a US column stays a US column", I.isDayFirst(["01/02/2026", "02/25/2026"]), false);
  const inCol = (h, i) => I.depositColumn(h.split(","), i);
  t.is("money in has its own column", inCol("Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit", 5), 6);
  t.is("withdrawals and deposits", inCol("Date,Description,Withdrawals,Deposits,Balance", 2), 3);
  t.is("one amount column stays on its own", inCol("Date,Description,Amount,Credit Card Type", 2), null);
  t.is("a card file with purchases as positive numbers", I.purchasesNegative([12.5, 30, 4, -46.5]), false);
  t.is("a bank file with purchases as negative numbers", I.purchasesNegative([-12.5, -30, 2000]), true);
  t.is("a shop name is not a date", I.findDate("MARKET 12 AUSTIN", 2026, today), null);
  t.is("nor are opening hours", I.findDate("24/7 FITNESS", 2026, today), null);
  t.is("a price per gallon is not a price", I.findAmounts("10.345 GAL @ $3.299 = 34.13").map(a => a.value).join(), "34.13");
  t.is("money in, on a pasted line", I.textParse("08/06/2026 REFUND SHOP 12.50 CR\n08/07/2026 SHOP 9.00", { today }).items.map(x => x.amount).join(), "-12.5,9");

  t.section("Reading a receipt");
  const receipt = (label, text, want) => t.is(label, I.parseReceiptText("HEB\n" + text).amount, want);
  receipt("cash handed over", "TOTAL 3.79\nTOTAL TENDERED 20.00\nCHANGE 16.21", 3.79);
  receipt("the figure on the next line", "MILK 3.50\nTOTAL\n$3.79\nCASH 20.00", 3.79);
  receipt("sales tax and savings after the total", "TOTAL 23.79\nTOTAL SALES TAX 1.79\nTOTAL YOU SAVED 5.00", 23.79);
  receipt("amount due", "AMOUNT DUE 12.00\nCASH 20.00\nCHANGE 8.00", 12);
  receipt("a tip", "TOTAL 43.30\nTIP 8.00\nTOTAL 51.30", 51.3);
  receipt("tax included", "TOTAL EXCL TAX 10.00\nTOTAL INCL TAX 11.00", 11);
  t.is("a refund says so", I.parseReceiptText("HEB\nTOTAL -12.00").refund, true);

  t.section("Typed figures");
  t.eq("a thousands comma", Util.parseMoney("1,200"), 1200, 0.001);
  t.eq("a decimal comma", Util.parseMoney("19,99%"), 19.99, 0.001);
  return t.report();
};
