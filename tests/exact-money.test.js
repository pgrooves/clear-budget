/* Money that went in one way and came out another.
 *
 * Each section is a figure that was reproduced wrong in the shipped app:
 *
 *   - "1,200" typed into a form saved as $1, and "$1,950" as nothing.
 *   - Deleting the transaction behind a paid bill left the bill ticked, so
 *     nobody had paid it and Safe To Spend rose by the whole amount.
 *   - Undoing a debt payment could leave the debt bigger or smaller than it was
 *     before the payment.
 *   - Import recorded one paycheck and one bill payment per month, whatever the
 *     statement said.
 *   - A minimum was held in full against a debt with less than that left on it.
 *   - The suggested balance came off the wrong row of a newest-first statement.
 *   - "$12.5" read as $12, and three ways of printing a minus were ignored.
 */
const { setToday, suite } = require("./harness");
const { Util, BudgetEngine: B, DebtEngine: D, ImportEngine: I } = require("./engine");

const CENT = 0.005;

function household(over) {
  return Object.assign({
    settings: { mode: "solo", names: ["ALEX"], tithePercent: 10, titheEnabled: false },
    currentMonth: "2026-08",
    income: [], bills: [], debts: [], spendingCategories: [], transactions: [], incomeLog: [],
    billsPaid: {}, billAmounts: {}, categoryFunding: {}, monthlyRollover: {}, creditCards: [], banks: [],
    balanceChecks: [{ id: "a1", date: "2026-08-05", amount: 5000, createdAt: 1 }]
  }, over);
}

module.exports = function run() {
  const t = suite("exact money - what goes in is what comes out");
  setToday("2026-08-06");

  t.section("A typed amount is read in full");
  {
    [["1200", 1200], ["1,200", 1200], ["$1,950", 1950], ["$45", 45], ["1,234.56", 1234.56],
     ["12,500", 12500], ["1,234,567.89", 1234567.89], [" 45.67 ", 45.67], [".99", 0.99],
     ["-50", -50], ["12,50", 12.5], ["1.234,56", 1234.56], [80, 80], ["0", 0]]
      .forEach(([typed, want]) => t.eq(JSON.stringify(typed), Util.parseMoney(typed), want, CENT));
    ["", "$", "abc", null, undefined].forEach(v =>
      t.ok(`${JSON.stringify(v)} is not a number`, Number.isNaN(Util.parseMoney(v))));
  }

  t.section("Deleting a payment unticks the bill it paid");
  {
    const rent = { id: "r", label: "RENT", amount: 1500, dueDateOfMonth: 20 };
    const txn = { id: "t1", date: "2026-08-06", month: "2026-08", amount: 1500, paymentType: "cash", categoryId: "r", categoryType: "bill", createdAt: 5 };
    const rec = { paid: true, paidDate: "2026-08-06", amount: 1500, createdAt: 6, txnId: "t1" };
    const other = { paid: true, paidDate: "2026-07-20", amount: 1500, createdAt: 2, txnId: null };
    const paid = household({ bills: [rent], transactions: [txn], billsPaid: { "2026-07": { r: other }, "2026-08": { r: rec } } });
    const safe = B.safeToSpend(paid);
    const ticks = B.billsPaidWithoutTxns(paid, ["t1"]);
    t.ok("the linked tick goes", !ticks["2026-08"].r);
    t.ok("a tick with no transaction behind it stays", ticks["2026-07"].r === other);
    t.ok("the household passed in is not touched", paid.billsPaid["2026-08"].r === rec);
    t.eq("Safe To Spend does not rise", B.safeToSpend({ ...paid, transactions: [], billsPaid: ticks }), safe, CENT);
    t.is("nothing linked, nothing to write", B.billsPaidWithoutTxns(paid, ["zzz"]), null);
  }

  t.section("Undoing a debt payment puts back exactly what it took");
  {
    const debt = (balance, originalBalance) => [{ id: "d", balance, originalBalance }];
    const pay = amount => ({ id: "p", amount, categoryType: "debt", categoryId: "d" });
    const roundTrip = (debts, amount) => {
      const txn = D.withApplied(debts, null, pay(amount));
      const after = D.applyPayment(debts, null, txn);
      return { txn, after, back: D.applyPayment(after, txn, null)[0].balance };
    };
    const over = roundTrip(debt(50, 3000), 100);
    t.eq("$100 against $50 clears it", over.after[0].balance, 0, CENT);
    t.eq("and undoing it gives $50 back, not $100", over.back, 50, CENT);
    t.eq("a balance above the original survives", roundTrip(debt(3400, 3000), 200).back, 3400, CENT);
    t.eq("cents survive", roundTrip(debt(1000.1, 1000.1), 33.33).back, 1000.1, CENT);

    // Edit the $100 to $30: the debt was 50, so 20 should be left.
    const edited = D.withApplied(over.after, over.txn, { ...over.txn, amount: 30 });
    const now = D.applyPayment(over.after, over.txn, edited);
    t.eq("editing it down re-measures from the real balance", now[0].balance, 20, CENT);
    t.eq("and that undoes exactly too", D.applyPayment(now, edited, null)[0].balance, 50, CENT);
    const moved = D.withApplied(over.after, over.txn, { ...over.txn, categoryType: "spending", categoryId: "g" });
    t.ok("moved off the debt, it carries no debt figure", !("debtApplied" in moved));

    t.eq("an older payment on an open debt comes back in full", D.applyPayment(debt(3200, 3000), pay(200), null)[0].balance, 3400, CENT);
    t.eq("an older payment that cleared a debt is held to the original", D.applyPayment(debt(0, 50), pay(100), null)[0].balance, 50, CENT);
  }

  t.section("Two paychecks in a month are two paychecks");
  {
    const fortnight = { id: "i", amount: 2000, dueDateOfMonth: 7, frequency: "biweekly" };
    const monthly = { id: "i", amount: 2000, dueDateOfMonth: 7, frequency: "monthly" };
    const log = [{ incomeId: "i", date: "2026-08-07", month: "2026-08", amount: 2000 }];
    t.is("the second one a fortnight later is new", B.paycheckLogged(fortnight, "2026-08-21", log), false);
    t.is("the same one is not", B.paycheckLogged(fortnight, "2026-08-07", log), true);
    t.is("nor is it a few days adrift from the tick", B.paycheckLogged(fortnight, "2026-08-10", log), true);
    t.is("a tick from the end of last month still counts", B.paycheckLogged(fortnight, "2026-09-01",
      [{ incomeId: "i", date: "2026-08-31", month: "2026-08" }]), true);
    t.is("weekly pay a week apart is new", B.paycheckLogged({ ...fortnight, frequency: "weekly" }, "2026-08-14", log), false);
    t.is("monthly stays at one a month", B.paycheckLogged(monthly, "2026-08-28", log), true);
    t.is("another source's paycheck is nothing to do with it", B.paycheckLogged({ ...monthly, id: "j" }, "2026-08-07", log), false);
  }

  t.section("Each payment of a repeating bill ticks its own date");
  {
    const cleaner = { id: "b", label: "CLEANER", amount: 100, dueDateOfMonth: 3, frequency: "weekly" };
    const rec = (paidDate, txnId) => ({ paid: true, paidDate, amount: 100, createdAt: 2, txnId });
    const s = paid => household({ bills: [cleaner, { id: "r", amount: 9, dueDateOfMonth: 1 }], billsPaid: { "2026-08": paid } });
    t.is("Aug 3 ticks the first", B.billKeyForPayment(s({}), "b", "2026-08-03", "x"), "b");
    t.is("Aug 10 ticks the second", B.billKeyForPayment(s({ b: rec("2026-08-03", "x") }), "b", "2026-08-10", "y"), "b:1");
    t.is("Aug 10 alone leaves Aug 3 owed", B.billKeyForPayment(s({}), "b", "2026-08-10", "y"), "b:1");
    t.is("already ticked by hand is not ticked again", B.billKeyForPayment(s({ "b:1": rec("2026-08-10", null) }), "b", "2026-08-11", "y"), null);
    t.is("a pending payment that posts is not a second one", B.billKeyForPayment(s({ "b:1": rec("2026-08-10", "y") }), "b", "2026-08-12", "y"), null);
    t.is("a monthly bill still takes one", B.billKeyForPayment(s({ r: rec("2026-08-01", "q") }), "r", "2026-08-20", "y"), null);
    t.is("tithe, which is not a stored bill, still works", B.billKeyForPayment(s({}), "tithe", "2026-08-03", "x"), "tithe");
  }

  t.section("A minimum is never more than what is left");
  {
    const loan = { id: "d", label: "LOAN", balance: 40, minimumPayment: 200, interestRate: 0, dueDateOfMonth: 8 };
    const paid = amount => [{ id: "t", date: "2026-08-06", month: "2026-08", amount, categoryId: "d", categoryType: "debt", tickPay: true, paymentType: "cash", createdAt: 9 }];
    const s = household({ debts: [loan] });
    t.eq("budgeted", B.totalDebtMins(s), 40, CENT);
    t.eq("reserved", B.unpaidDebtMins(s), 40, CENT);
    t.eq("Safe To Spend holds back $40 across both months", B.safeToSpend(s), 4960, CENT);
    t.eq("the interest split agrees", D.principalSplit(s.debts)[0].min, 40, CENT);
    const part = household({ debts: [{ ...loan, balance: 10 }], transactions: paid(30) });
    t.eq("$30 of the $40 paid leaves $10", B.unpaidDebtMins(part), 10, CENT);
    t.eq("and the month's minimum is still $40", B.totalDebtMins(part), 40, CENT);
    const two = household({ debts: [{ ...loan, balance: 250 }] });
    t.eq("$250 at $200 a month is $200 then $50", B.safeToSpend(two), 4750, CENT);
    t.eq("a normal minimum is untouched", B.totalDebtMins(household({ debts: [{ ...loan, balance: 3000 }] })), 200, CENT);

    // The projection hands a cleared debt's full minimum on, so the pace it is
    // given must not have the cap taken out of it as well.
    const pace = household({ debts: [loan, { ...loan, id: "e", balance: 5000, minimumPayment: 100 }],
      transactions: [{ id: "h", date: "2026-07-10", month: "2026-07", amount: 300, categoryId: "e", categoryType: "debt" }] });
    t.eq("paying exactly the minimums is still no extra", B.debtPace(pace).extra, 0, CENT);
  }

  t.section("The closing balance is the last thing that happened");
  {
    const row = (date, amount, runningBalance) => ({ date, amount, runningBalance });
    const list = [row("2026-08-05", -50, 900), row("2026-08-05", -40, 950), row("2026-08-04", -10, 990)];
    t.eq("newest first", I.closingBalanceOf(list), 900, CENT);
    t.eq("oldest first", I.closingBalanceOf(list.slice().reverse()), 900, CENT);
    t.eq("all one day, newest first", I.closingBalanceOf(list.slice(0, 2)), 900, CENT);
    t.eq("all one day, oldest first", I.closingBalanceOf(list.slice(0, 2).reverse()), 900, CENT);
    t.is("no balances at all", I.closingBalanceOf([row("2026-08-05", -50, null)]), null);
  }

  t.section("Amounts are read whole, with their sign");
  {
    const M = "\u2212", N = "\u2013";
    [["$12.5", 12.5], ["1,234.5", 1234.5], ["-$12.5", -12.5], ["(12.5)", -12.5], ["(52.40)", -52.4],
     [M + "52.40", -52.4], [M + " $52.40", -52.4], [N + "52.40", -52.4], ["- $52.40", -52.4], ["52.40-", -52.4],
     ["-$ 52.40", -52.4], ["$1,234.56", 1234.56], ["+$20.00", 20],
     ["HEB - $52.40", 52.4], ["REF-$52.40", 52.4]]
      .forEach(([text, want]) => {
        const got = I.findAmounts(text);
        t.eq(text, got.length === 1 ? got[0].value : NaN, want, CENT);
      });
    ["T-1044", "10.5 GAL", "STORE 1044"].forEach(text => t.is(`${text} holds no money`, I.findAmounts(text).length, 0));
    [["-50", -50], [M + "50", -50], ["50-", -50], ["12.5", 12.5], ["12.5-", -12.5], ["(50)", -50], ["1,234.56", 1234.56]]
      .forEach(([cell, want]) => t.eq(`cell ${cell}`, I.parseAmountCell(cell), want, CENT));
    t.ok("an empty cell is not zero", Number.isNaN(I.parseAmountCell("")));
    const r = I.textParse("08/05/2026 HEB 52.40- 900.00\n08/04/2026 ACME 100.00 952.40", { today: new Date("2026-08-06T12:00:00Z") });
    t.eq("a trailing minus in a statement row", r.items[0].amount, -52.4, CENT);
    t.is("leaves a clean name", r.items[0].description, "HEB");
    t.eq("and the balance beside it", r.items[0].runningBalance, 900, CENT);
  }

  return t.report();
};
