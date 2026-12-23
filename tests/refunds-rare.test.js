/* Income and bills that land a few times a year, money back on purchases, and
   figures printed with a comma before the cents. */
const { BudgetEngine: B, ImportEngine: I, DebtEngine: D } = require("./engine");
const { suite, setToday } = require("./harness");

module.exports = function () {
  const t = suite("quarterly and yearly items, refunds, comma decimals");
  setToday("2026-08-06");
  const base = o => ({
    currentMonth: "2026-08", settings: { titheEnabled: false, tithePercent: 10 },
    balanceChecks: [{ id: "a", date: "2026-08-05", amount: 5000, createdAt: 1 }],
    income: [], incomeLog: [], bills: [], billsPaid: {}, debts: [], creditCards: [], transactions: [],
    spendingCategories: [{ id: "g", label: "GROCERIES", budgeted: 100 }, { id: "c", label: "CLOTHES", budgeted: 100 }],
    categoryFunding: {}, monthlyRollover: {}, ...o
  });
  const bonus = { id: "i", label: "BONUS", amount: 12000, dueDateOfMonth: 15, frequency: "yearly", nextDate: "2027-03-15" };
  const car = { id: "b", label: "INSURANCE", amount: 600, dueDateOfMonth: 31, frequency: "quarterly", nextDate: "2026-08-31" };
  const dates = (kind, item, months, o) => months.map(m => {
    const s = base({ currentMonth: m, ...o });
    return (kind === "bill" ? B.billOccurrences(s, item, m) : B.landingsForMonth(s, item, m)).map(x => x.date + ":" + x.amount).join();
  }).join("|");

  t.section("They land whole, in the month they are due, and in no other");
  t.is("a yearly bonus", dates("income", bonus, ["2026-08", "2027-02", "2027-03", "2027-04", "2028-03"]), "||2027-03-15:12000||2028-03-15:12000");
  t.is("a quarterly bill, on the last day of shorter months too",
    dates("bill", car, ["2026-07", "2026-08", "2026-09", "2026-11", "2027-02", "2027-05"]),
    "|2026-08-31:600||2026-11-30:600|2027-02-28:600|2027-05-31:600");
  t.is("a leap day", dates("bill", { ...car, frequency: "yearly", nextDate: "2028-02-29" }, ["2028-02", "2029-02", "2032-02"]),
    "2028-02-29:600|2029-02-28:600|2032-02-29:600");
  t.is("the next date rolls on by itself", B.nextDateFor(car, "2026-09-01"), "2026-11-30");
  t.is("and does not move before it is due", B.nextDateFor(bonus, "2026-08-06"), "2027-03-15");

  t.section("A bonus that is months away is not spending money");
  const rent = { id: "r", label: "RENT", amount: 5500, dueDateOfMonth: 12 };
  const oldBonus = { ...bonus, dueDateOfMonth: 10 };
  t.is("safe to spend ignores it", B.safeToSpend(base({ income: [oldBonus], bills: [rent] })), -500);
  const undated = { ...oldBonus };
  delete undated.nextDate;
  t.is("with no date it counts for nothing yet", B.safeToSpend(base({ income: [undated], bills: [rent] })), -500);
  t.is("and the app asks for one", B.needsNextDate(undated), true);
  t.is("a yearly bill with no date still falls due, to be safe", dates("bill", { id: "b", amount: 600, dueDateOfMonth: 9, frequency: "yearly" }, ["2026-08"]), "2026-08-09:600");
  t.is("due this month, it is held back whole", B.safeToSpend(base({ bills: [car] })), 4400);
  t.is("due in another, it is not", B.safeToSpend(base({ bills: [{ ...car, nextDate: "2026-12-01" }] })), 5000);

  t.section("Averages in the budget, real money in the month");
  {
    const pay = { id: "p", label: "PAY", amount: 4000, dueDateOfMonth: 1, frequency: "monthly" };
    const s = base({ income: [pay, bonus], bills: [{ ...car, nextDate: "2026-09-30" }] });
    t.is("the budget counts a twelfth", B.totalIncome(s), 5000);
    t.is("this month expects the paycheck alone", B.expectedIncome(s), 4000);
    t.is("a quarterly bill takes a third off the surplus", B.extraForDebt(s), 5000 - 200 - 200);
    t.is("but nothing off a month it skips", B.billsSubtotal(s), 0);
    const paid = { ...s, incomeLog: [{ id: "l", incomeId: "p", amount: 4000, date: "2026-08-01", month: "2026-08", landingIndex: 0, createdAt: 1 }] };
    t.is("everything due has arrived", B.fundedShare(paid), 1);
  }

  {
    const p = B.billProgress(base({ bills: [{ ...car, nextDate: "2026-12-01" }, { id: "r", label: "RENT", amount: 10, dueDateOfMonth: 9 }] }));
    t.is("a bill not due this month is not counted as paid", [p.cleared, p.count].join(), "0,1");
  }

  t.section("Payments and deposits find them");
  {
    const s = base({ income: [{ ...bonus, nextDate: "2026-09-05" }], bills: [{ ...car, nextDate: "2026-09-10" }] });
    t.is("a bonus three weeks early is that bonus", JSON.stringify(B.paycheckSlot(s, s.income[0], "2026-08-14")), '{"month":"2026-09","landingIndex":0}');
    t.is("money far from any date fills nothing", B.paycheckSlot(s, s.income[0], "2026-06-01").landingIndex, -1);
    t.is("so is a premium paid early", JSON.stringify(B.billSlotForPayment(s, "b", "2026-08-20", "x", false, 600)), '{"month":"2026-09","key":"b"}');
    const ticked = base({ bills: [{ ...car, nextDate: "2027-08-20" }], billsPaid: { "2026-08": { b: { paid: true, amount: 600, paidDate: "2026-08-06", createdAt: 9 } } } });
    t.is("a tick from before it was yearly can still be undone", dates("bill", ticked.bills[0], ["2026-08"], { billsPaid: ticked.billsPaid }), "2026-08-06:600");
    const moved = B.withNextDate({ ...car }, "2026-12-15", true);
    t.is("saying the next one is in December drops the one in August", dates("bill", moved, ["2026-08", "2026-12", "2027-03"]), "|2026-12-15:600|2027-03-15:600");
  }

  t.section("Money back on a debit purchase");
  const row = (id, amount, o) => ({ id, date: "2026-08-06", month: "2026-08", amount, categoryId: "g", categoryType: "spending", paymentType: "cash", cardId: null, note: "SHOP", createdAt: 100 + id.length, ...o });
  {
    const none = base({}), bought = base({ transactions: [row("x", 60)] }), back = base({ transactions: [row("x", 60), row("yy", -60)] });
    t.is("buying takes it off", B.safeToSpend(bought), 4940);
    t.is("the refund puts it back", B.safeToSpend(back), B.safeToSpend(none));
    t.is("and out of what was spent", B.categorySpent(back, "g"), 0);
    const last = base({ transactions: [row("yy", -60)] });
    t.is("a refund for something bought before", B.safeToSpend(last), 5060);
    const funded = o => base({ categoryFunding: { "2026-08": { g: 100 } }, ...o });
    t.is("set aside money is not made bigger than it was", B.safeToSpend(funded({ transactions: [row("yy", -60)] })), 4960);
    t.is("and is refilled by a refund", B.safeToSpend(funded({ transactions: [row("x", 60), row("yy", -20)] })), 4900);
  }

  t.section("Money back on a card");
  const card = (id, amount, o) => row(id, amount, { paymentType: "credit", cardId: "k", ...o });
  {
    const cards = { creditCards: [{ id: "k", label: "VISA" }] };
    const owed = list => B.totalUnpaidCredit(base({ ...cards, transactions: list }));
    t.is("comes off what the card is owed", owed([card("x", 60), card("yy", -20)]), 40);
    const s = base({ ...cards, transactions: [card("x", 60, { date: "2026-08-01" }), card("yy", 50, { categoryId: "c", date: "2026-08-02" }), card("zzz", -50, { categoryId: "c" })] });
    t.is("from its own category first", B.creditState(s).open.map(o => o.categoryId + o.amount).join(), "g60");
    t.is("more back than is owed waits for the next purchase", owed([card("yy", -20, { date: "2026-08-02" }), card("x", 60)]), 40);
    t.is("and never makes the card owe less than nothing", owed([card("yy", -20)]), 0);
    const funded = base({ ...cards, categoryFunding: { "2026-08": { g: 100 } }, transactions: [card("x", 60), card("yy", -20)] });
    t.is("set aside money stays whole", B.safeToSpend(funded), 4900);

    const debt = { id: "d", label: "VISA", balance: 0, balanceSet: 0, balanceSetOn: "2026-08-01", balanceSetAt: 1, minimumPayment: 0, interestRate: 0, dueDateOfMonth: 9, cardId: "k" };
    let doc = base({ creditCards: [{ id: "k", label: "VISA", debtId: "d" }], debts: [debt] });
    const go = (change) => { doc = { ...doc, ...B.changeTransactions(doc, change).patch }; return doc.debts[0].balance; };
    t.is("a linked card: bought", go({ add: [card("x", 60, { date: "2026-08-02", createdAt: 10 })] }), 60);
    t.is("paid", go({ add: [row("p", 60, { categoryId: "d", categoryType: "debt", date: "2026-08-03", createdAt: 11 })] }), 0);
    t.is("refunded, so the card owes you", go({ add: [card("r", -60, { date: "2026-08-04", createdAt: 12 })] }), -60);
    t.is("bought again", go({ add: [card("n", 80, { date: "2026-08-05", createdAt: 13 })] }), 20);
    t.is("only the difference is held back", B.totalUnpaidCredit(doc), 20);
    t.is("taking the refund out undoes it", go({ remove: ["r"] }), 80);
  }

  t.section("A refund never pays a bill or passes for the purchase");
  {
    const s = base({ bills: [{ id: "b", label: "POWER", amount: 60, dueDateOfMonth: 9 }] });
    const res = B.changeTransactions(s, { add: [row("yy", -60, { categoryId: "b", categoryType: "bill" })] });
    t.is("no tick", res.ticked, 0);
    t.is("and none written", JSON.stringify((res.patch.billsPaid || {})["2026-08"] || {}), "{}");
    const cand = a => [{ date: "2026-08-06", amount: a, description: "SHOP" }];
    t.is("the purchase is not already logged", I.matchStored(cand(60), [row("yy", -60)])[0], null);
    t.is("the refund is", I.matchStored(cand(-60), [row("yy", -60)])[0].exact, true);
    t.is("says so", ["AMAZON REFUND", "TARGET RETURN", "FEE REVERSAL"].every(I.saysRefund), true);
    t.is("does not", ["IRS TREAS TAX REFUND", "RETURNED PAYMENT", "PAYROLL", "ZELLE FROM SAM"].some(I.saysRefund), false);
  }

  t.section("A comma before the cents");
  {
    const read = x => I.textParse(x, { today: new Date(2026, 7, 20) }).items.map(i => i.date.slice(5) + " " + i.amount).join();
    t.is("pasted rows", read("08/06/2026 CAFE 12,50\n08/07/2026 SHOP 1.234,56\n08/08/2026 X -5,00"), "08-06 12.5,08-07 1234.56,08-08 -5");
    t.is("with dotted dates", read("06.08.2026 CAFE 3,20\n07.08.2026 SHOP 10,00"), "08-06 3.2,08-07 10");
    t.is("dollars are read as before", read("08/06/2026 CAFE $1,234\n08/07/2026 SHOP 5,20 $4.00"), "08-06 1234,08-07 4");
    t.is("a date is not an amount", read("AUG 06,26 CAFE $5"), "08-06 5");
    t.is("a receipt", I.parseReceiptText("CAFE\n06.08.2026\nTOTAL 1.012,49").amount, 1012.49);
    t.is("and a dollar one", I.parseReceiptText("CAFE\nTOTAL $1,012.49").amount, 1012.49);
  }
  return t.report();
};
