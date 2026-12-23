/* Everything one logged entry has to move, and everything it must leave alone:
 * a debt's balance, a bill's tick, money set aside, last month's rollover, and
 * which month a payment is for. */
const { setToday, suite } = require("./harness");
const { Util, BudgetEngine: B, DebtEngine: D, ImportEngine: I } = require("./engine");

const CENT = 0.005;
const base = over => ({
  currentMonth: "2026-08", settings: { titheEnabled: false, tithePercent: 10 },
  balanceChecks: [{ id: "a", date: "2026-08-01", amount: 5000, createdAt: 10 }],
  income: [], incomeLog: [], bills: [], billsPaid: {}, debts: [], transactions: [],
  spendingCategories: [], categoryFunding: {}, creditCards: [], monthlyRollover: {}, ...over
});
let clock = 1000;
const txn = (id, date, amount, over) => ({
  id, date, month: date.slice(0, 7), amount, paymentType: "cash", categoryId: "", categoryType: "spending",
  createdAt: ++clock, source: "manual", ...over
});
const pay = (id, date, amount, debtId, over) => txn(id, date, amount, { categoryId: debtId, categoryType: "debt", ...over });
const change = (s, c) => ({ ...s, ...B.changeTransactions(s, c).patch });
const roll = (s, iso) => { setToday(iso); return { ...s, ...B.autoAdvancePatch(s) }; };
const debt = (s, id) => s.debts.find(d => d.id === id).balance;
const ticks = (s, m) => Object.keys((s.billsPaid || {})[m] || {}).sort().join();

module.exports = function run() {
  const t = suite("the ledger: one entry, everything it moves");
  setToday("2026-08-20");

  const visa = over => {
    const d = { id: "d", label: "VISA", balance: 1000, minimumPayment: 0, interestRate: 0, dueDateOfMonth: 10, cardId: "c", balanceSetOn: "2026-08-10", balanceSetAt: 500, ...over };
    return { balanceSet: d.balance, ...d };
  };
  const cards = [{ id: "c", label: "VISA", debtId: "d" }];
  const buy = (id, date, amount, over) => txn(id, date, amount, { paymentType: "credit", cardId: "c", ...over });

  t.section("A card purchase is owed on the card");
  {
    const s = base({ debts: [visa()], creditCards: cards });
    const one = change(s, { add: [buy("x", "2026-08-20", 200)] });
    t.eq("the balance goes up", debt(one, "d"), 1200, CENT);
    t.eq("paying it brings it back", debt(change(one, { add: [pay("p", "2026-08-20", 200, "d")] }), "d"), 1000, CENT);
    t.eq("an edit moves it by the difference", debt(change(one, { edit: [{ id: "x", amount: 150 }] }), "d"), 1150, CENT);
    t.eq("switching it to debit takes it off", debt(change(one, { edit: [{ id: "x", paymentType: "cash", cardId: null }] }), "d"), 1000, CENT);
    t.eq("deleting it takes it off", debt(change(one, { remove: ["x"] }), "d"), 1000, CENT);
    t.eq("one from before the balance was typed is already in it", debt(change(s, { add: [buy("y", "2026-08-09", 200)] }), "d"), 1000, CENT);
    t.eq("and so is a payment", debt(change(s, { add: [pay("y", "2026-08-09", 200, "d")] }), "d"), 1000, CENT);
    const typed = { ...one, debts: [visa({ balance: 1234, balanceSetOn: "2026-08-20", balanceSetAt: ++clock })] };
    t.eq("typing the balance again settles everything before it", debt(change(typed, { remove: ["x"] }), "d"), 1234, CENT);
    const lost = { ...one, debts: s.debts };
    t.eq("a balance another phone wrote over is right again after the next change", debt(change(lost, { add: [buy("z", "2026-08-20", 1)] }), "d"), 1201, CENT);
    const undated = base({ debts: [visa({ balanceSetOn: undefined, balanceSetAt: undefined })], creditCards: cards });
    t.eq("an old balance takes today's purchases", debt(change(undated, { add: [buy("x", "2026-08-20", 200)] }), "d"), 1200, CENT);
    t.eq("but not an import of older ones", debt(change(undated, { add: [buy("x", "2026-08-05", 200)] }), "d"), 1000, CENT);
    t.eq("a card with no debt touches nothing", debt(change({ ...s, creditCards: [{ id: "c", label: "VISA", debtId: null }], debts: [visa({ cardId: null })] }, { add: [buy("x", "2026-08-20", 200)] }), "d"), 1000, CENT);
  }

  t.section("Spending paid in full is not also a minimum");
  {
    const s = base({ debts: [visa({ balance: 0, minimumPayment: 35 })], creditCards: cards });
    const one = change(s, { add: [buy("x", "2026-08-20", 200)] });
    t.eq("only the $200 is held", B.safeToSpend(s) - B.safeToSpend(one), 200, CENT);
    t.eq("no minimum on top", B.debtMinStillDue(one, one.debts[0]), 0, CENT);
    const gone = { ...one, creditCards: [], debts: [visa({ balance: 200, minimumPayment: 35, cardId: null })] };
    t.eq("still true once the card is deleted", B.safeToSpend(s) - B.safeToSpend(gone), 200, CENT);
    const july = base({ creditFrom: "2026-07", debts: [visa({ balance: 1200, minimumPayment: 35 })], creditCards: cards, transactions: [buy("x", "2026-07-20", 200)] });
    t.eq("paying last month's $200 covers this month's $35, and only September's is added", 5000 - B.safeToSpend(july), 235, CENT);
    const part = { ...july, transactions: [buy("x", "2026-07-20", 20)] };
    t.eq("paying last month's $20 leaves $15 of it", B.debtMinStillDue(part, part.debts[0]), 15, CENT);
  }

  t.section("Card spending and the debt-free date");
  {
    const loan = { id: "l", label: "LOAN", balance: 3000, minimumPayment: 150, interestRate: 9, dueDateOfMonth: 5 };
    const s = base({ debts: [visa({ balance: 2000, minimumPayment: 60, interestRate: 20 }), loan], creditCards: cards,
      transactions: ["05", "06", "07"].map(m => pay("h" + m, "2026-" + m + "-09", 400, "d")) });
    const dates = x => { const p = D.project(x.debts, B.debtProjectionBasis(x)); return p.debtFreeDate + " " + p.totalInterest; };
    const bought = change(s, { add: [buy("x", "2026-08-20", 700)] });
    t.is("shopping that will be paid in full does not move it", dates(bought), dates(s));
    t.is("nor does paying for the shopping", dates(change(bought, { add: [pay("p", "2026-08-20", 700, "d")] })), dates(s));
    const only = change(base({ debts: [visa({ balance: 0, minimumPayment: 35 })], creditCards: cards }), { add: [buy("x", "2026-08-20", 700)] });
    t.is("a card with only shopping on it is clear next month", D.project(only.debts, B.debtProjectionBasis(only)).debtFreeDate, "SEP 2026");
    const paidFor = { ...s, transactions: s.transactions.concat(["05", "06", "07"].map(m => buy("b" + m, "2026-" + m + "-04", 100))) };
    t.eq("the pace leaves out what went back on the card", B.observedDebtPace(s, 3).perMonth - B.observedDebtPace(paidFor, 3).perMonth, 100, CENT);
  }

  t.section("The order payments are undone in does not matter");
  {
    const s = base({ debts: [visa({ balance: 500 })] });
    const both = change(change(s, { add: [pay("p", "2026-08-20", 300, "d")] }), { add: [pay("q", "2026-08-20", 300, "d")] });
    t.eq("two of $300 clear $500", debt(both, "d"), 0, CENT);
    const undone = change(both, { remove: ["p"] });
    t.eq("without the first, the second took its full $300", debt(undone, "d"), 200, CENT);
    t.eq("without either, it is where it began", debt(change(undone, { remove: ["q"] }), "d"), 500, CENT);
    let seed = 7, bad = 0;
    const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let i = 0; i < 1500; i++) {
      const start = rnd(1000);
      let live = base({ debts: [visa({ balance: start })], creditCards: cards });
      for (let k = 0; k < 8; k++) {
        const ids = live.transactions.map(x => x.id), what = rnd(4), date = "2026-08-1" + (1 + rnd(9));
        if (what < 2 || !ids.length) live = change(live, { add: [what ? pay("z" + i + k, date, 1 + rnd(400), "d") : buy("z" + i + k, date, 1 + rnd(400))] });
        else if (what === 2) live = change(live, { remove: [ids[rnd(ids.length)]] });
        else live = change(live, { edit: [{ id: ids[rnd(ids.length)], amount: 1 + rnd(400) }] });
      }
      let want = start;
      live.transactions.slice().sort((a, b) => a.createdAt - b.createdAt).forEach(x => {
        want = x.categoryType === "debt" ? Math.max(0, want - x.amount) : want + x.amount;
      });
      if (Math.abs(want - debt(live, "d")) > CENT) bad++;
    }
    t.is("any mix of changes ends where the entries that are left say", bad, 0);
  }

  t.section("Groceries on a card, with the grocery money set aside");
  {
    const s = base({ debts: [visa({ balance: 0 })], creditCards: cards,
      spendingCategories: [{ id: "g", label: "GROCERIES", budgeted: 400 }], categoryFunding: { "2026-08": { g: 400 } } });
    const safe = B.safeToSpend(s);
    const one = change(s, { add: [buy("x", "2026-08-20", 150, { categoryId: "g" })] });
    t.eq("buying does not free the money", B.safeToSpend(one), safe, CENT);
    t.eq("it is held for the card", B.creditState(one).setAside, 150, CENT);
    t.eq("paying the card changes nothing either", B.safeToSpend(change(one, { add: [pay("p", "2026-08-20", 150, "d")] })), safe, CENT);
    t.eq("going over costs only what is over", B.safeToSpend(change(one, { add: [buy("y", "2026-08-20", 300, { categoryId: "g" })] })), safe - 50, CENT);
    t.eq("money spent by debit cannot cover the card too", B.safeToSpend(change(one, { add: [txn("y", "2026-08-20", 300, { categoryId: "g" })] })), safe - 50, CENT);
    const next = roll(one, "2026-09-01");
    t.eq("still held after the month turns", B.creditState(next).setAside, 150, CENT);
    t.eq("and still not freed", B.safeToSpend(next), 5000 - 150, CENT);
  }

  t.section("Pending purchases");
  {
    const p = txn("x", "2026-08-02", 80, { pending: true });
    const at = date => B.projectedBalance(base({ transactions: [p], balanceChecks: [{ id: "a", date, amount: 5000, createdAt: 5e12 }] }));
    t.eq("still coming a few days on", at("2026-08-05"), 4920, CENT);
    t.eq("still coming on day 13", at("2026-08-15"), 4920, CENT);
    t.eq("a balance two weeks later already knows", at("2026-08-16"), 5000, CENT);
  }

  t.section("A tick follows its transaction");
  {
    const bills = [{ id: "r", label: "RENT", amount: 900, dueDateOfMonth: 3 }, { id: "w", label: "CLEANER", amount: 50, dueDateOfMonth: 5, frequency: "weekly", nextDate: "2026-08-05" }];
    const s = base({ bills, spendingCategories: [{ id: "g", label: "MISC", budgeted: 0 }], transactions: [txn("x", "2026-08-03", 900, { categoryId: "g", merchantKey: "LANDLORD" })] });
    const filed = change(s, { edit: [{ id: "x", categoryId: "r", categoryType: "bill" }], learn: true });
    t.is("filed under the bill: ticked", ticks(filed, "2026-08"), "r");
    t.is("and remembered", filed.billMap.LANDLORD, "r");
    const moved = change(filed, { edit: [{ id: "x", categoryId: "g", categoryType: "spending" }], learn: true });
    t.is("moved off it: unticked", ticks(moved, "2026-08"), "");
    t.is("and forgotten", moved.billMap.LANDLORD, undefined);
    t.eq("an edit of the amount reaches the tick", change(filed, { edit: [{ id: "x", amount: 950 }] }).billsPaid["2026-08"].r.amount, 950, CENT);
    const weekly = change(s, { add: ["2026-08-12", "2026-08-05", "2026-08-19"].map((d, i) => txn("w" + i, d, 50, { categoryId: "w", categoryType: "bill" })) });
    t.is("three weekly payments tick three dates", ticks(weekly, "2026-08"), "w,w:1,w:2");
    const linked = { ...s, billsPaid: { "2026-08": { r: { paid: true, paidDate: "2026-08-03", amount: 900, createdAt: 1, txnId: "x" } } } };
    t.is("a tick linked by hand survives a change of spending category", ticks(change(linked, { edit: [{ id: "x", categoryId: "", categoryType: "spending" }] }), "2026-08"), "r");
  }

  t.section("The bank row for a bill already ticked by hand");
  {
    const s = base({ bills: [{ id: "r", label: "RENT", amount: 900, dueDateOfMonth: 5 }],
      billsPaid: { "2026-08": { r: { paid: true, paidDate: "2026-08-05", amount: 900, createdAt: 99, txnId: null } } } });
    const s2 = change(s, { add: [txn("x", "2026-08-06", 905, { source: "import" })], bills: { x: "r" } });
    t.is("they are linked", s2.billsPaid["2026-08"].r.txnId, "x");
    t.eq("and come off once, at the bank's figure", B.projectedBalance(s2), 5000 - 905, CENT);
  }

  t.section("Paid just before the 1st");
  {
    setToday("2026-08-31");
    const rent = { id: "r", label: "RENT", amount: 900, dueDateOfMonth: 1 };
    const s = base({ bills: [rent], billsPaid: { "2026-08": { r: { paid: true, paidDate: "2026-08-01", amount: 900, createdAt: 1, txnId: "old" } } } });
    const s2 = change(s, { add: [txn("x", "2026-08-30", 900, { categoryId: "r", categoryType: "bill" })] });
    t.is("ticks next month's", ticks(s2, "2026-09"), "r");
    t.eq("so paying early costs nothing that was not already held", B.safeToSpend(s2), B.safeToSpend(s), CENT);
    t.is("a payment mid-month with nothing left to pay ticks nothing", ticks(change(s, { add: [txn("y", "2026-08-15", 900, { categoryId: "r", categoryType: "bill" })] }), "2026-09"), "");
    const job = { id: "i", label: "PAY", amount: 2000, dueDateOfMonth: 1, frequency: "monthly" };
    const aug = { id: "e", incomeId: "i", landingIndex: 0, amount: 2000, date: "2026-08-01", month: "2026-08", createdAt: 1 };
    const inc = base({ income: [job], incomeLog: [aug] });
    const slot = B.paycheckSlot(inc, job, "2026-08-31");
    t.is("a paycheck for the 1st is the 1st's", slot.month + slot.landingIndex, "2026-090");
    const got = { ...inc, incomeLog: [aug, { id: "f", incomeId: "i", amount: 2000, date: "2026-08-31", createdAt: 99, ...slot }] };
    t.eq("and is not still to come", B.cashFlowOutlook(got).end || B.projectedBalance(got), B.cashFlowOutlook(inc).end || 7000, CENT);
    t.is("the same one again is not new", B.paycheckSlot(got, job, "2026-08-31"), null);
    const late = { ...job, dueDateOfMonth: 31 };
    const lateSlot = B.paycheckSlot(base({ income: [late] }), late, "2026-09-01");
    t.is("one due the 31st that lands on the 1st stays August's", lateSlot.month, "2026-08");
    const two = { id: "j", label: "PAY", amount: 1000, dueDateOfMonth: 25, frequency: "biweekly", nextDate: "2026-09-08" };
    const early = B.paycheckSlot(base({ income: [two] }), two, "2026-08-25");
    t.is("a fortnightly one from before its next date does not fill that date", early.month, "2026-08");
  }

  t.section("A missed minimum is still owed next month");
  {
    setToday("2026-08-31");
    const loan = { id: "l", label: "LOAN", balance: 3000, minimumPayment: 200, interestRate: 0, dueDateOfMonth: 15, balanceSet: 3000, balanceSetOn: "2026-08-01", balanceSetAt: 1 };
    const s = base({ debts: [loan] });
    const next = roll(s, "2026-09-01");
    t.is("it is on the list", B.carriedItems(next).map(c => c.id + " " + c.amount).join(), "2026-08|min:l 200");
    t.eq("both minimums are held back", B.safeToSpend(next), 5000 - 400, CENT);
    const tick = change(next, { add: [pay("p", "2026-09-01", 200, "l", { tickPay: true, minFor: "2026-08", settledIn: "2026-09" })] });
    t.eq("paying it moves nothing", B.safeToSpend(tick), 5000 - 400, CENT);
    t.is("it leaves the list", B.carriedItems(tick).length, 0);
    t.is("and can be undone", B.carriedSettled(tick).map(c => c.id).join(), "txn|p");
    t.eq("September's is still due", B.debtMinStillDue(tick, tick.debts[0]), 200, CENT);
    t.eq("and shows nothing paid toward it", B.debtPaidToward(tick, tick.debts[0]), 0, CENT);
    const lump = change(next, { add: [pay("p", "2026-09-01", 300, "l")] });
    t.eq("an ordinary payment settles the oldest first", B.carriedTotal(lump, "debt"), 0, CENT);
    t.eq("then this month", B.debtMinStillDue(lump, lump.debts[0]), 100, CENT);
    const lateLog = change(next, { add: [pay("p", "2026-08-15", 200, "l")] });
    t.is("logging August's payment late clears it", B.carriedItems(lateLog).length, 0);
    const waived = { ...next, billsPaid: { "2026-08": { "min:l": { paid: true, amount: 0, waived: 200, paidDate: "2026-09-01", createdAt: 99 } } } };
    t.eq("not owed stops asking", B.carriedTotal(waived), 0, CENT);
    t.is("paid on time carries nothing", B.carriedItems(roll(change(s, { add: [pay("p", "2026-08-15", 200, "l")] }), "2026-09-01")).length, 0);
    const small = { ...next, debts: [{ ...loan, balance: 250 }] };
    t.eq("never more than is left on the debt", 5000 - B.safeToSpend(small), 250, CENT);
    setToday("2026-08-31");
    const soon = base({ debts: [{ ...loan, dueDateOfMonth: 2 }] });
    const ahead = roll(change(soon, { add: [pay("p", "2026-08-02", 200, "l"), pay("q", "2026-08-30", 200, "l")] }), "2026-09-01");
    t.eq("paying on the 30th for the 2nd counts for the 2nd", B.debtMinStillDue(ahead, ahead.debts[0]), 0, CENT);
  }

  t.section("Last month's spending, logged after it closed");
  {
    setToday("2026-08-31");
    const s = base({ spendingCategories: [{ id: "g", label: "GROCERIES", budgeted: 400 }], transactions: [txn("x", "2026-08-10", 100, { categoryId: "g" })] });
    const next = roll(s, "2026-09-02");
    t.eq("$300 rolled over", next.monthlyRollover["2026-09"].g, 300, CENT);
    const more = change(next, { add: [txn("y", "2026-08-28", 120, { categoryId: "g" })] });
    t.eq("$120 more in August leaves $180", more.monthlyRollover["2026-09"].g, 180, CENT);
    t.eq("taking it back restores it", change(more, { remove: ["y"] }).monthlyRollover["2026-09"].g, 300, CENT);
    t.is("spending all of it leaves none", change(next, { add: [txn("y", "2026-08-28", 500, { categoryId: "g" })] }).monthlyRollover["2026-09"].g, undefined);
    t.is("this month's spending does not touch it", B.changeTransactions(next, { add: [txn("y", "2026-09-01", 5, { categoryId: "g" })] }).patch.monthlyRollover, undefined);
    const cleared = { ...next, monthlyRollover: { "2026-09": {} } };
    t.is("one cleared in the review stays cleared", B.changeTransactions(cleared, { add: [txn("y", "2026-08-28", 5, { categoryId: "g" })] }).patch.monthlyRollover, undefined);
  }

  t.section("Each logged purchase answers for one row of an import");
  {
    const row = (date, description) => ({ date, amount: 20, description });
    const mine = [txn("x", "2026-08-10", 20, { note: "LUNCH" })];
    const out = I.matchStored([row("2026-08-12", "CAFE A"), row("2026-08-11", "CAFE B"), null, row("2026-08-10", "LUNCH")], mine);
    t.is("the exact one takes it", out.map(x => x ? (x.exact ? "exact" : "near") : "new").join(), "new,new,new,exact");
    t.is("otherwise the closest date does", I.matchStored([row("2026-08-12", "CAFE A"), row("2026-08-11", "CAFE B")], mine).map(x => x ? "near" : "new").join(), "new,near");
  }

  t.section("The next seven days run past the end of the month");
  {
    setToday("2026-08-28");
    const s = base({ bills: [{ id: "r", label: "RENT", amount: 900, dueDateOfMonth: 1 }, { id: "e", label: "POWER", amount: 90, dueDateOfMonth: 20 }], billsPaid: { "2026-08": { r: { paid: true, amount: 900, paidDate: "2026-08-01", txnId: null, createdAt: 1 } } } });
    t.is("September's rent is due soon", B.billProgress(s).dueSoon.map(o => o.date).join(), "2026-09-01");
  }

  t.section("Same day as the balance, and already out of it");
  {
    setToday("2026-08-01");
    const s = base({ debts: [visa({ balance: 500, balanceSetOn: "2026-07-01" })] });
    t.eq("left after: comes off", B.projectedBalance(change(s, { add: [pay("p", "2026-08-01", 100, "d")] })), 4900, CENT);
    const out = change(s, { add: [pay("p", "2026-08-01", 100, "d", { inBalance: "a" })] });
    t.eq("already out: does not", B.projectedBalance(out), 5000, CENT);
    t.eq("but the debt still goes down", debt(out, "d"), 400, CENT);
  }

  t.section("What the setup statement shows as paid already");
  {
    setToday("2026-08-19");
    const items = [];
    ["2026-06", "2026-07", "2026-08"].forEach(m => {
      items.push({ date: m + "-03", amount: -900, description: "LANDLORD LLC" }, { date: m + "-15", amount: 2500, description: "ACME PAYROLL" });
      if (m < "2026-08") items.push({ date: m + "-25", amount: -60, description: "GYM CLUB" });
    });
    const found = I.detectRecurring(items, {});
    const rows = label => found.income.concat(found.bills).find(x => x.label.indexOf(label) === 0).rows;
    const s = base({ balanceChecks: [{ id: "a", date: "2026-08-10", amount: 5000, createdAt: 1 }],
      bills: [{ id: "r", label: "RENT", amount: 900, dueDateOfMonth: 3 }, { id: "y", label: "GYM", amount: 60, dueDateOfMonth: 25 }],
      income: [{ id: "i", label: "PAY", amount: 2500, dueDateOfMonth: 15, frequency: "monthly" }] });
    const given = { bills: [{ id: "r", rows: rows("LANDLORD") }, { id: "y", rows: rows("GYM") }], income: [{ id: "i", rows: rows("ACME") }] };
    const about = { paymentType: "cash", person: "ME" };
    const done = { ...s, ...B.settleFromStatement(s, given, about) };
    t.is("rent is ticked, the gym is not", ticks(done, "2026-08"), "r");
    t.is("the paycheck is in", done.incomeLog.map(e => e.date + e.landingIndex).join(), "2026-08-150");
    t.is("nothing is written for earlier months", done.transactions.length, 1);
    t.eq("Safe To Spend holds back the gym and next month's rent, not this one's", B.safeToSpend(done), 5000 + 2500 - 60 - 900, CENT);
    const again = B.settleFromStatement(done, given, about);
    t.is("running it twice adds nothing", !!(again.transactions || again.incomeLog || again.billsPaid), false);
    const typed = { ...s, transactions: [txn("x", "2026-08-04", 900, { note: "RENT" })] };
    const link = B.settleFromStatement(typed, given, about);
    t.is("one already typed in is linked, not written again", !link.transactions && link.billsPaid["2026-08"].r.txnId, "x");
    const card = { ...s, ...B.settleFromStatement(s, { bills: given.bills, income: [] }, { paymentType: "credit", person: "ME" }) };
    t.eq("from a card statement it is owed on the card", B.totalUnpaidCredit(card), 900, CENT);
  }

  t.section("Nothing handed over has a hole in it");
  {
    setToday("2026-08-20");
    const s = base({ debts: [visa()], creditCards: cards, bills: [{ id: "r", label: "RENT", amount: 900, dueDateOfMonth: 3 }], transactions: [txn("x", "2026-08-03", 900, { pending: true, needsCategory: true })] });
    const patch = B.changeTransactions(s, { add: [buy("y", "2026-08-20", 5)], edit: [{ id: "x", pending: undefined, needsCategory: undefined, categoryId: "r", categoryType: "bill" }], learn: true }).patch;
    const holes = v => v === undefined || (v && typeof v === "object" && Object.keys(v).some(k => holes(v[k])));
    t.is("no undefined values, which the database refuses", holes(patch), false);
    t.is("the household passed in is untouched", s.transactions[0].pending && s.debts[0].balance, 1000);
    t.ok("a plain purchase goes out as an append", B.changeTransactions(s, { add: [buy("y", "2026-08-20", 5)] }).appended);
  }

  return t.report();
};
