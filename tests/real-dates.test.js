/* Weekly and fortnightly items on real dates, and everything that hangs off
 * them: tithe per paycheck, which date a payment settles, how many bills are
 * done, and what a repeated row in an import means. */
const { setToday, suite } = require("./harness");
const { Util: U, BudgetEngine: B, ImportEngine: I } = require("./engine");

const CENT = 0.005;
const base = over => ({
  currentMonth: "2026-08", settings: { titheEnabled: false, tithePercent: 10 },
  balanceChecks: [{ id: "a", date: "2026-08-10", amount: 5000, createdAt: 10 }],
  income: [], incomeLog: [], bills: [], billsPaid: {}, debts: [], transactions: [],
  spendingCategories: [], categoryFunding: {}, creditCards: [], ...over
});
const datesOver = (item, months) => {
  const out = [];
  let ym = months[0];
  for (; ym <= months[1]; ym = U.nextMonthYM(ym)) {
    B.landingsForMonth(base({ currentMonth: ym, income: [item] }), item, ym).forEach(l => out.push(l.date));
  }
  return out;
};

module.exports = function run() {
  const t = suite("real dates — a fortnight does not restart on the 1st");
  setToday("2026-08-10");
  const PAY = { id: "i", label: "PAY", amount: 2000, frequency: "biweekly", dueDateOfMonth: 14, nextDate: "2026-08-14" };

  t.section("Every other Friday is every other Friday");
  {
    const year = datesOver(PAY, ["2026-08", "2027-07"]);
    t.is("the first few", year.slice(0, 5).join(" "), "2026-08-14 2026-08-28 2026-09-11 2026-09-25 2026-10-09");
    t.is("26 in a year", year.length, 26);
    const gaps = year.slice(1).map((d, i) => (Date.parse(d) - Date.parse(year[i])) / 86400000);
    t.ok("always 14 days apart", gaps.every(g => g === 14));
    t.is("every Friday of 2027, which has 53", datesOver({ ...PAY, frequency: "weekly" }, ["2027-01", "2027-12"]).length, 53);
    t.is("across a leap day", datesOver({ ...PAY, nextDate: "2028-02-18" }, ["2028-02", "2028-03"]).join(" "), "2028-02-18 2028-03-03 2028-03-17 2028-03-31");
  }

  t.section("Nothing is invented before the date it starts");
  {
    const bill = { id: "b", label: "CLEANER", amount: 100, frequency: "weekly", dueDateOfMonth: 14, nextDate: "2026-08-14" };
    t.is("a new one owes nothing earlier", B.billOccurrences(base(), bill).map(o => o.day).join(), "14,21,28");
    t.is("an old one keeps what was already asked for", B.billOccurrences(base(), { ...bill, nextDateSetOn: "2026-08-10" }).map(o => o.day).join(), "7,14,21,28");
    t.is("the months before it keep the dates they had", B.billOccurrences(base(), { ...bill, dueDateOfMonth: 3 }, "2026-07").length, 0);
    t.is("a bad date is no date", B.needsNextDate({ ...bill, nextDate: "2026-02-31" }), true);
    t.is("nor is a monthly item asked for one", B.needsNextDate({ ...bill, frequency: "monthly", nextDate: "" }), false);
    t.is("the next one from today", B.nextDateFor(bill, "2026-08-15"), "2026-08-21");
    t.is("typing the same date back changes nothing", JSON.stringify(B.withNextDate(bill, "2026-08-14", true)), JSON.stringify(bill));
  }

  t.section("Twice a month is two days, whichever way round");
  {
    const days = i => B.landingsForMonth(base(), { id: "i", amount: 1, frequency: "semimonthly", ...i }, "2026-09").map(l => l.day).join();
    t.is("the 1st and the 16th", days({ dueDateOfMonth: 1 }), "1,16");
    t.is("the 30th pairs with the 15th, not with the 45th", days({ dueDateOfMonth: 30 }), "15,30");
    t.is("the days that were entered", days({ dueDateOfMonth: 5, secondDay: 20 }), "5,20");
  }

  t.section("Entering a date moves this month's ticks to the nearest one");
  {
    const was = { id: "b", label: "CLEANER", amount: 100, frequency: "weekly", dueDateOfMonth: 3 };
    const s = base({ bills: [was], billsPaid: { "2026-08": { b: { paid: true, amount: 100, paidDate: "2026-08-03", createdAt: 1 } } },
      billAmounts: { "2026-08": { "b:2": 140 } } });
    const next = B.withNextDate(was, "2026-08-14", true);
    const after = { ...s, bills: [next], ...B.reschedulePatch(s, "bill", was, next) };
    const occ = B.billOccurrences(after, next);
    t.is("dates", occ.map(o => o.day).join(), "7,14,21,28");
    t.is("the tick from the 3rd is on the 7th", occ.map(o => +o.paid).join(), "1,0,0,0");
    t.eq("the 17th's price is on the 14th", occ[1].amount, 140, CENT);
    t.eq("money already paid is still paid", B.billPaymentsSinceAnchor(after, { date: "2026-08-01", createdAt: 0 }), 100, CENT);

    const pay = { ...PAY, nextDate: undefined, dueDateOfMonth: 1 };
    const log = [{ id: "L", incomeId: "i", landingIndex: 0, amount: 2000, date: "2026-08-01", month: "2026-08" }];
    const si = base({ income: [pay], incomeLog: log });
    const np = B.withNextDate(pay, "2026-08-14", true);
    const ai = { ...si, income: [np], ...B.reschedulePatch(si, "income", pay, np) };
    t.eq("a check already received does not answer for one to come", B.incomeStillExpected(ai), 4000, CENT);
    t.eq("and is still received", B.receivedIncome(ai), 2000, CENT);
  }

  t.section("10% of a $2,000 check is $200");
  {
    const s = over => base({ settings: { titheEnabled: true, tithePercent: 10 }, income: [PAY], ...over });
    t.is("each one", B.titheLandings(s()).map(l => l.share).join(), "200,200");
    t.eq("so the month owes $400", B.titheDue(s()), 400, CENT);
    t.eq("while the budget keeps its average", B.tithe(s()), 433.33, 0.01);
    const got = s({ incomeLog: [{ id: "x", label: "SIDE JOB", amount: 1000, date: "2026-08-09", month: "2026-08" }] });
    t.eq("a side job adds its own tithe", B.titheDue(got), 500, CENT);
    t.eq("and does not stand in for a paycheck", B.incomeStillExpected(got), 4000, CENT);
    const no = s({ incomeLog: [{ id: "x", label: "REFUND", amount: 1000, date: "2026-08-09", month: "2026-08", tithe: false }] });
    t.eq("unless it was logged with tithe off", B.titheDue(no), 400, CENT);
    const more = s({ incomeLog: [{ id: "x", incomeId: "i", landingIndex: 0, amount: 2300, date: "2026-08-14", month: "2026-08" }] });
    t.eq("a bigger check owes more", B.titheDue(more), 430, CENT);
    const odd = s({ income: [{ ...PAY, amount: 333.33 }, { ...PAY, id: "j", amount: 777.77 }] });
    const walked = B.cashFlowOutlook(odd).events ? B.cashFlowOutlook(odd).events.filter(e => e.kind === "tithe" && e.date < "2026-09").reduce((a, e) => a + e.amount, 0) : null;
    if (walked != null) t.eq("the forecast takes out exactly what is owed", -walked, B.titheDue(odd), CENT);
  }

  t.section("A weekly bill is not done after one week");
  {
    const w = { id: "w", label: "CLEANER", amount: 100.5, frequency: "weekly", dueDateOfMonth: 7, nextDate: "2026-08-07" };
    const one = base({ bills: [w], billsPaid: { "2026-08": { w: { paid: true, amount: 100.5, paidDate: "2026-08-07" } } } });
    const p = B.billProgress(one, "2026-08-22");
    t.is("not cleared", p.cleared, 0);
    t.eq("three still to go", p.remaining, 301.5, CENT);
    t.is("two overdue", p.overdue.length, 2);
    t.is("one coming up", p.dueSoon.length, 1);
    t.is("the rows print as they add up", [U.fmtExact(100.5), U.fmtExact(402)].join(), "$100.50,$402");
    t.is("no minus on a zero", U.fmtMoney(-0.3, 0) + U.fmtMoney(-0.001, 2) + U.fmtMoney(-0.3, 2), "$0$0.00-$0.30");
  }

  t.section("A payment settles the date it was for");
  {
    const w = { id: "w", label: "CLEANER", amount: 100, frequency: "weekly", dueDateOfMonth: 7, nextDate: "2026-08-07" };
    const s = paid => base({ bills: [w], billsPaid: { "2026-08": paid || {} } });
    const slot = (...a) => { const x = B.billSlotForPayment(...a); return x && x.month + " " + x.key; };
    t.is("filed on the 21st, it is the third week", slot(s(), "w", "2026-08-21", "t", true), "2026-08 w:2");
    const hand = s({ "w:2": { paid: true, paidDate: "2026-08-21", amount: 100 } });
    t.is("a hand tick for the same week is pointed at it", slot(hand, "w", "2026-08-22", "t", true), "2026-08 w:2");
    t.is("where an import leaves it be", slot(hand, "w", "2026-08-22", "t"), null);
    const linked = s({ "w:1": { paid: true, paidDate: "2026-08-14", amount: 100, txnId: "t" } });
    t.is("saving it again stays on its own week", slot(linked, "w", "2026-08-14", "t", true), "2026-08 w:1");
    const late = { ...s(), currentMonth: "2026-09", bills: [{ id: "r", label: "RENT", amount: 900, dueDateOfMonth: 28 }],
      carryOver: { "2026-08": { bills: { r: { billId: "r", label: "RENT", amount: 900, date: "2026-08-28" } } } } };
    t.is("paid on the 2nd, a bill due on the 28th is last month's", slot(late, "r", "2026-09-02", "t"), "2026-08 r");
    t.is("paid on the 28th, it is this month's", slot(late, "r", "2026-09-28", "t"), "2026-09 r");
  }

  t.section("The same row twice in one import");
  {
    const row = (description, amount, more) => ({ date: "2026-08-05", description, amount, runningBalance: null, ...more });
    const f = (rows, src) => I.repeatedRows(rows, src).map(Number).join("");
    const overlap = [row("HEB", 20, { part: 0 }), row("HEB", 20, { part: 1 })];
    t.is("overlapping screenshots", f(overlap, "shot"), "01");
    t.is("two coffees in one screenshot, one in the next", f([row("C", 5, { part: 0 }), row("C", 5, { part: 0 }), row("C", 5, { part: 1 })], "shot"), "001");
    t.is("pasted twice", f(overlap, "paste"), "01");
    t.is("a CSV lists each once", f(overlap, "csv"), "00");
    t.is("different balances are different purchases", f([row("C", 5, { runningBalance: 95 }), row("C", 5, { runningBalance: 90 })], "paste"), "00");
    t.is("the same balance is the same one", f([row("C", 5, { runningBalance: 95 }), row("C", 5, { runningBalance: 95 })], "csv"), "01");
    const pool = [{ date: "2026-08-05", amount: 5, note: "COFFEE" }];
    const c = { date: "2026-08-05", amount: 5, description: "COFFEE" };
    t.is("one stored coffee answers for one of two", [I.takeExactDupe(c, pool), I.takeExactDupe(c, pool)].join(), "true,false");
    const read = I.textParse("08/05/2026 HEB $20.00\n\f08/05/2026 HEB $20.00\n08/06/2026 SHELL $30.00", { today: new Date("2026-08-10T12:00:00") });
    t.is("the reader knows which screenshot", read.items.map(i => i.part).join(), "0,1,1");
  }

  t.section("The setup wizard sees the cadence");
  {
    const found = dates => I.detectRecurring(dates.map(date => ({ date, amount: 2000, description: "ACME PAYROLL" }))).income[0];
    const f = found(["2026-06-05", "2026-06-19", "2026-07-03", "2026-07-17", "2026-07-31"]);
    t.is("every other Friday", f.frequency + " " + f.nextDate, "biweekly 2026-07-31");
    const h = found(["2026-05-15", "2026-06-01", "2026-06-15", "2026-07-01", "2026-07-15"]);
    t.is("the 1st and the 15th", [h.frequency, h.dueDateOfMonth, h.secondDay].join(" "), "semimonthly 15 1");
    t.is("once a month", found(["2026-05-01", "2026-06-01", "2026-07-01"]).frequency, "monthly");
  }

  return t.report();
};
