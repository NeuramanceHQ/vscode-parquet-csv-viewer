module TableAuditKernel

import TableAuditCore

%default total

export
auditTableQuality :
  Bits32 -> Bits32 -> Bits32 -> Bits32 -> Bits32 ->
  Bits32 -> Bits32 -> Bits32 -> Bits32 -> Bits32 -> String
auditTableQuality rows cols nulls maxNullBps mismatches ssn ein ccLuhn secrets maxPii =
  auditTableQualityInt
    (cast rows)
    (cast cols)
    (cast nulls)
    (cast maxNullBps)
    (cast mismatches)
    (cast ssn)
    (cast ein)
    (cast ccLuhn)
    (cast secrets)
    (cast maxPii)

export
verifyFinancialBalance :
  Int64 -> Int64 -> Int64 -> Int64 -> Int64 ->
  Int64 -> Int64 -> Int64 -> String
verifyFinancialBalance debit credit assets liabilities equity hasDC hasBS tol =
  verifyFinancialBalanceInt
    (cast debit)
    (cast credit)
    (cast assets)
    (cast liabilities)
    (cast equity)
    (cast hasDC)
    (cast hasBS)
    (cast tol)
