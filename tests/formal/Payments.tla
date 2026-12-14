------------------------------- MODULE Payments -------------------------------
EXTENDS Naturals, Sequences, FiniteSets
\* One three-installment loan. Each date is month * 100 + day. Even the
\* latest day plus grace fits in February. An exception marks January paid.
VARIABLES scenario, phase, plans, terms, rows
vars == <<scenario, phase, plans, terms, rows>>
Days == {5, 15, 25}
Base == scenario[1]
Cut == scenario[2]
NewDay == scenario[3]
Grace == scenario[4]
Stored == scenario[5]
Key == Cut * 100 + Base
\* A schedule has both a stored boundary and a payment day. Moving
\* earlier changes both, while a later day retains the selected boundary.
Plan(day) == <<Cut * 100 + (IF day < Base THEN day ELSE Base), day>>
Orig(m, day) == m * 100 + (IF m < Cut THEN Base ELSE day)
Price(d, history) == IF d < Key THEN 100 ELSE history[Len(history)]
\* The fourth row carries the selected payment's price, not the last one's.
Ledger(day, history, defer) ==
  [m \in 1..(IF defer THEN 4 ELSE 3) |->
    LET d == Orig(m,day)
        priceDate == IF m = 4 THEN Orig(Cut,day) ELSE d
    IN <<d, IF m < Cut THEN d ELSE d + Grace, Price(priceDate,history),
          IF m = 1 THEN 1 ELSE 0, IF defer /\ m = Cut THEN 1 ELSE 0>>]

Init ==
  /\ scenario \in Days \X {2,3} \X Days \X {0,2} \X {0,1}
  /\ phase = 0 /\ plans = (IF Stored = 1 THEN {Plan(Base)} ELSE {})
  /\ terms = <<125,200>>
  /\ rows = [m \in 1..3 |-> <<m * 100 + Base, m * 100 + Base,
       IF m < Cut THEN 100 ELSE 200, IF m = 1 THEN 1 ELSE 0, 0>>]

Reschedule ==
  /\ phase = 0 /\ phase' = 1
  /\ plans' = {Plan(NewDay)}
  /\ rows' = Ledger(NewDay, terms, FALSE)
  /\ UNCHANGED <<scenario, terms>>
Compact ==
  /\ phase = 1 /\ phase' = 2
  /\ terms' = <<terms[Len(terms)]>>
  /\ rows' = Ledger((CHOOSE x \in plans : TRUE)[2], terms', FALSE)
  /\ UNCHANGED <<scenario, plans>>
Defer ==
  /\ phase = 2 /\ phase' = 3
  /\ rows' = Ledger((CHOOSE x \in plans : TRUE)[2], terms, TRUE)
  /\ UNCHANGED <<scenario, plans, terms>>
Next == Reschedule \/ Compact \/ Defer \/ (phase = 3 /\ UNCHANGED vars)

UniqueOriginals == Cardinality({rows[m][1] : m \in DOMAIN rows}) = Len(rows)
ActiveCount == Cardinality({m \in DOMAIN rows : rows[m][5] = 0}) = 3
PastUnchanged == \A m \in 1..(Cut-1) :
  rows[m] = <<m * 100 + Base,m * 100 + Base,100,IF m = 1 THEN 1 ELSE 0,0>>
ScheduleApplied == phase = 0 \/
  (plans = {Plan(NewDay)} /\
   \A m \in Cut..Len(rows) : rows[m][1] = m * 100 + NewDay)
NoResurrection == phase = 0 \/ Stored = 0 \/ NewDay >= Base \/
  (\A p \in plans : p[1] # Key)
CompactionStable == phase # 2 \/ rows = Ledger(NewDay, <<125,200>>, FALSE)
DeferralStable == phase # 3 \/
  (rows[4][3] = rows[Cut][3] /\ rows[Cut][5] = 1 /\ rows[4][5] = 0)
=============================================================================
