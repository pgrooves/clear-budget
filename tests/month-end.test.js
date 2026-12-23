/* What survives the turn of the month, what a payment clears, and how long the
 * debts take: all the places money used to vanish or be counted twice. */
const { setToday, suite } = require("./harness");
const { BudgetEngine: B, DebtEngine: D } = require("./engine");

const CENT = 0.005;
const base = over => ({
  currentMonth: "2026-08", settings: { titheEnabled: false, tithePercent: 10 },
  balanceChecks: [{ id: "a", date: "2026-08-31", amount: 5000, createdAt: 10 }],
  income: [], incomeLog: [], bills: [], billsPaid: {}, debts: [], transactions: [],
  spendingCategories: [], categoryFunding: {}, creditCards: [], monthlyRollover: {}, ...over
});
const roll = (s, iso) => { setToday(iso); return { ...s, ...B.autoAdvancePatch(s) }; };
const card = (id, date, amount, cardId) => ({ id, date, month: date.slice(0, 7), amount, cardId, paymentType: "credit", createdAt: 1 });
const pay = (id, date, amount, debtId) => ({ id, date, month: date.slice(0, 7), amount, categoryId: debtId, categoryType: "debt", paymentType: "cash", createdAt: 99 });

module.exports = function run() {
  const t = suite("month end — nothing owed disappears, nothing paid is owed twice");
  setToday("2026-08-31");

  t.section("An unpaid bill is still owed on the 1st");
  {
    const gym = { id: "g", label: "GYM", amount: 50, dueDateOfMonth: 20 };
    const s = base({ bills: [{ id: "r", label: "RENT", amount: 600, dueDateOfMonth: 28 }, gym, { id: "v", label: "POT", amount: 80, dueDateOfMonth: 28, category: "savings" }],
      billsPaid: { "2026-08": { g: { paid: true, paidDate: "2026-08-20", amount: 50, createdAt: 1 } } } });
    const next = roll(s, "2026-09-01");
    t.is("only the unpaid one, and not the savings", B.carriedItems(next).map(c => c.id).join(), "2026-08|r");
    t.eq("reserved", B.carriedTotal(next), 600, CENT);
    const without = { ...next, carryOver: {} };
    t.eq("Safe To Spend holds it back from today", B.safeToSpend(without) - B.safeToSpend(next), 600, CENT);
    const dearer = { ...next, bills: next.bills.map(b => b.id === "r" ? { ...b, amount: 700 } : b) };
    t.eq("a rise since does not change what was owed", B.carriedTotal(dearer), 600, CENT);
    t.is("a bill added since was never owed", B.carriedItems({ ...next, bills: next.bills.concat({ id: "n", amount: 9, dueDateOfMonth: 1 }) }).length, 1);
    t.is("a deleted bill asks for nothing", B.carriedItems({ ...next, bills: [gym] }).length, 0);
    const paid = { ...next, billsPaid: { "2026-08": { ...next.billsPaid["2026-08"], r: { paid: true, paidDate: "2026-09-01", amount: 600, createdAt: 99, settledIn: "2026-09" } } } };
    t.eq("paying it moves nothing: it was already held back", B.safeToSpend(paid), B.safeToSpend(next), CENT);
    t.eq("and it is off the balance", B.projectedBalance(paid), 4400, CENT);
    t.is("a settled one can be taken back", B.carriedSettled(paid).map(c => c.id).join(), "2026-08|r");
    const waived = { ...next, billsPaid: { "2026-08": { ...next.billsPaid["2026-08"], r: { paid: true, amount: 0, waived: 600, paidDate: "2026-09-01", createdAt: 99 } } } };
    t.eq("not owed costs nothing", B.projectedBalance(waived) + B.carriedTotal(waived), 5000, CENT);
    t.is("two months away carries both", B.carriedItems(roll(s, "2026-10-02")).map(c => c.month + c.key).join(), "2026-08r,2026-09g,2026-09r");
  }

  t.section("Tithe on what was actually received");
  {
    const s = base({ settings: { titheEnabled: true, tithePercent: 10 },
      income: [{ id: "i", label: "PAY", amount: 3000, dueDateOfMonth: 15, frequency: "monthly" }, { id: "j", label: "NEVER CAME", amount: 900, dueDateOfMonth: 20, frequency: "monthly" }],
      incomeLog: [{ id: "L", incomeId: "i", landingIndex: 0, amount: 3000, date: "2026-08-15", month: "2026-08" }],
      billsPaid: { "2026-08": { "tithe:i:0": { paid: true, amount: 100, paidDate: "2026-08-15", createdAt: 1 } } } });
    const next = roll(s, "2026-09-01");
    t.eq("$300 owed, $100 given", B.carriedTotal(next, "tithe"), 200, CENT);
    const rec = { ...next, billsPaid: { "2026-08": { ...next.billsPaid["2026-08"], "tithe:late": { paid: true, amount: 150, paidDate: "2026-09-01", createdAt: 99 } } } };
    t.eq("a part payment leaves the rest", B.carriedTotal(rec, "tithe"), 50, CENT);
    t.eq("and comes off once", B.projectedBalance(rec), 4850, CENT);
  }

  t.section("Card spending waits for the card to be paid");
  {
    const linked = { debts: [{ id: "d", label: "VISA", balance: 1200, minimumPayment: 0, interestRate: 0, dueDateOfMonth: 10, cardId: "c" }], creditCards: [{ id: "c", label: "VISA", debtId: "d" }] };
    const s = base({ ...linked, transactions: [card("x", "2026-08-12", 1200, "c")] });
    const next = roll(s, "2026-09-01");
    t.eq("$1,200 in August is still owed on Sep 1", B.safeToSpend(next), 3800, CENT);
    const paid = { ...next, debts: [{ ...linked.debts[0], balance: 0 }], transactions: next.transactions.concat(pay("p", "2026-09-01", 1200, "d")) };
    t.eq("paying it is not a second $1,200", B.safeToSpend(paid), 3800, CENT);
    t.eq("nothing is left on the card", B.totalUnpaidCredit(paid), 0, CENT);
    const part = { ...next, transactions: next.transactions.concat(card("y", "2026-09-01", 100, "c"), pay("p", "2026-09-01", 700, "d")) };
    t.is("oldest spending first", B.unpaidCreditByCard(part).map(o => o.amount + " " + o.oldest).join(), "600 2026-08");
    const later = { ...next, transactions: next.transactions.concat(pay("p", "2026-09-01", 1200, "d"), card("y", "2026-09-02", 80, "c")) };
    t.eq("a payment does not clear what came after it", B.totalUnpaidCredit(later), 80, CENT);

    const loose = roll(base({ transactions: [card("x", "2026-08-12", 300, ""), { ...card("y", "2026-08-13", 50, "gone") }] }), "2026-09-01");
    t.eq("a card linked to nothing carries too", B.totalUnpaidCredit(loose), 350, CENT);
    const ticked = { ...loose, billsPaid: { "2026-09": { "credit:none": { paid: true, amount: 300, paidDate: "2026-09-01", createdAt: 99 } } } };
    t.eq("and a tick clears it", B.totalUnpaidCredit(ticked), 50, CENT);
    t.eq("taking it off the balance once", B.safeToSpend(ticked), B.safeToSpend(loose), CENT);
    const old = { ...base({ transactions: [card("x", "2026-07-12", 999, "")] }) };
    t.eq("months before this began are not dug up", B.totalUnpaidCredit(old), 0, CENT);
  }

  t.section("A payment is a payment, whichever button logged it");
  {
    setToday("2026-08-31");
    const debt = { id: "d", label: "LOAN", balance: 5000, minimumPayment: 200, interestRate: 0, dueDateOfMonth: 31 };
    const before = base({ debts: [debt] });
    const after = { ...before, debts: [{ ...debt, balance: 4800 }], transactions: [pay("p", "2026-08-31", 200, "d")] };
    t.eq("still held back before", B.unpaidDebtMins(before), 200, CENT);
    t.eq("not after", B.unpaidDebtMins(after), 0, CENT);
    t.eq("so paying it moves nothing", B.safeToSpend(after), B.safeToSpend(before), CENT);
  }

  t.section("How long the debts take");
  {
    const visa = { id: "v", label: "VISA CARD", balance: 20000, minimumPayment: 500, interestRate: 18 };
    const held = D.project([visa], { startMonth: "2026-08", holdTotal: 630 });
    let b = 20000, n = 0;
    while (b > 0.005 && n < 600) { b = b * (1 + 0.18 / 12) - 630; n++; }
    t.is("$630 a month stays $630 as the minimum falls", held.months, n);
    t.is("a $15 minimum is $15", D.project([{ id: "m", label: "STORE CARD", balance: 300, minimumPayment: 15, interestRate: 0 }], { startMonth: "2026-08", decliningMinimums: false }).months, 20);
    t.is("no minimum pays nothing", D.project([{ id: "m", label: "IOU", balance: 300, minimumPayment: 0, interestRate: 0 }], { startMonth: "2026-08" }).months, null);

    const s = base({ debts: [{ ...visa }], transactions: [pay("a", "2026-02-10", 900, "v"), pay("b", "2026-07-10", 300, "v")] });
    t.eq("the months with nothing count", B.observedDebtPace(s).perMonth, 100, CENT);
    const steady = base({ debts: [{ ...visa }], transactions: [pay("a", "2026-06-10", 700, "v"), pay("b", "2026-07-10", 700, "v")] });
    const was = D.project(steady.debts, B.debtProjectionBasis(steady));
    const now = { ...steady, debts: [{ ...visa, balance: 19300 }], transactions: steady.transactions.concat(pay("c", "2026-08-10", 700, "v")) };
    const is = D.project(now.debts, B.debtProjectionBasis(now));
    t.is("logging this month's payment does not move the date", is.debtFreeDate, was.debtFreeDate);
    t.eq("nor the interest", is.totalInterest, was.totalInterest, 0.05);
    const big = { ...now, debts: [{ ...visa, balance: 15000 }], transactions: steady.transactions.concat(pay("c", "2026-08-10", 5000, "v")) };
    t.ok("a bigger one brings it closer", D.project(big.debts, B.debtProjectionBasis(big)).months < was.months);
  }

  setToday("2026-08-31");
  return t.report();
};
