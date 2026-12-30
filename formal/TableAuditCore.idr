module TableAuditCore

import Decidable.Equality

%default total

absInt : Integer -> Integer
absInt x = if x < 0 then negate x else x

public export
nullRateWithin : Integer -> Integer -> Integer -> Integer -> Bool
nullRateWithin rows cols nulls maxNullBps =
  let totalCells = rows * cols in
  if totalCells <= 0 || nulls <= 0
    then True
    else nulls * 10000 <= totalCells * maxNullBps

public export
hasAnyFinancial : Bool -> Bool -> Bool
hasAnyFinancial True _ = True
hasAnyFinancial False True = True
hasAnyFinancial False False = False

public export
dcBalanced : Bool -> Integer -> Integer -> Integer -> Bool
dcBalanced False _ _ _ = True
dcBalanced True debit credit tol = absInt (debit - credit) <= tol

public export
bsBalanced : Bool -> Integer -> Integer -> Integer -> Integer -> Bool
bsBalanced False _ _ _ _ = True
bsBalanced True assets liabilities equity tol = absInt (assets - (liabilities + equity)) <= tol

public export
data TableQualityProof :
  (totalRows : Integer) ->
  (totalCols : Integer) ->
  (nullCells : Integer) ->
  (maxNullBps : Integer) ->
  (typeMismatches : Integer) ->
  (piiTotal : Integer) ->
  (secretKeyHits : Integer) ->
  (maxPiiFindings : Integer) ->
  Type where
  QualityFailed :
    (code : String) ->
    (reason : String) ->
    TableQualityProof totalRows totalCols nullCells maxNullBps typeMismatches piiTotal secretKeyHits maxPiiFindings
  QualityWarned :
    (code : String) ->
    (reason : String) ->
    (0 hasSchema : (totalCols > 0) = True) ->
    (0 noSecrets : (secretKeyHits <= 0) = True) ->
    (0 piiWithin : (piiTotal <= maxPiiFindings) = True) ->
    (0 nullWithin : nullRateWithin totalRows totalCols nullCells maxNullBps = True) ->
    TableQualityProof totalRows totalCols nullCells maxNullBps typeMismatches piiTotal secretKeyHits maxPiiFindings
  QualityPassed :
    (0 hasSchema : (totalCols > 0) = True) ->
    (0 hasRows : (totalRows > 0) = True) ->
    (0 noSecrets : (secretKeyHits <= 0) = True) ->
    (0 piiZero : (piiTotal <= 0) = True) ->
    (0 nullWithin : nullRateWithin totalRows totalCols nullCells maxNullBps = True) ->
    (0 typesClean : (typeMismatches <= 0) = True) ->
    TableQualityProof totalRows totalCols nullCells maxNullBps typeMismatches piiTotal secretKeyHits maxPiiFindings

public export
decideTableQuality :
  (totalRows : Integer) ->
  (totalCols : Integer) ->
  (nullCells : Integer) ->
  (maxNullBps : Integer) ->
  (typeMismatches : Integer) ->
  (piiTotal : Integer) ->
  (secretKeyHits : Integer) ->
  (maxPiiFindings : Integer) ->
  TableQualityProof totalRows totalCols nullCells maxNullBps typeMismatches piiTotal secretKeyHits maxPiiFindings
decideTableQuality totalRows totalCols nullCells maxNullBps typeMismatches piiTotal secretKeyHits maxPiiFindings with (totalCols > 0) proof colPrf
  decideTableQuality totalRows totalCols nullCells maxNullBps typeMismatches piiTotal secretKeyHits maxPiiFindings | False =
    QualityFailed "EMPTY_SCHEMA" "Table contains zero columns"
  decideTableQuality totalRows totalCols nullCells maxNullBps typeMismatches piiTotal secretKeyHits maxPiiFindings | True with (secretKeyHits <= 0) proof secPrf
    decideTableQuality totalRows totalCols nullCells maxNullBps typeMismatches piiTotal secretKeyHits maxPiiFindings | True | False =
      QualityFailed "SECRET_KEY_LEAK_DETECTED" "Embedded API secret or bearer token detected in table cells"
    decideTableQuality totalRows totalCols nullCells maxNullBps typeMismatches piiTotal secretKeyHits maxPiiFindings | True | True with (piiTotal <= maxPiiFindings) proof piiMaxPrf
      decideTableQuality totalRows totalCols nullCells maxNullBps typeMismatches piiTotal secretKeyHits maxPiiFindings | True | True | False =
        QualityFailed "PII_LIMIT_EXCEEDED" "Unredacted PII findings (SSN/EIN/Luhn card) exceeded configured ceiling"
      decideTableQuality totalRows totalCols nullCells maxNullBps typeMismatches piiTotal secretKeyHits maxPiiFindings | True | True | True with (nullRateWithin totalRows totalCols nullCells maxNullBps) proof nullPrf
        decideTableQuality totalRows totalCols nullCells maxNullBps typeMismatches piiTotal secretKeyHits maxPiiFindings | True | True | True | False =
          QualityFailed "NULL_RATE_EXCEEDED" "Null cell density exceeded configured basis-point threshold"
        decideTableQuality totalRows totalCols nullCells maxNullBps typeMismatches piiTotal secretKeyHits maxPiiFindings | True | True | True | True with (totalRows > 0) proof rowPrf
          decideTableQuality totalRows totalCols nullCells maxNullBps typeMismatches piiTotal secretKeyHits maxPiiFindings | True | True | True | True | False =
            QualityWarned "EMPTY_TABLE_ROWS" "Schema loaded cleanly with zero preview rows" colPrf secPrf piiMaxPrf nullPrf
          decideTableQuality totalRows totalCols nullCells maxNullBps typeMismatches piiTotal secretKeyHits maxPiiFindings | True | True | True | True | True with (piiTotal <= 0) proof piiZeroPrf
            decideTableQuality totalRows totalCols nullCells maxNullBps typeMismatches piiTotal secretKeyHits maxPiiFindings | True | True | True | True | True | False =
              QualityWarned "PII_FINDINGS_PRESENT" "PII patterns detected within configured warning threshold" colPrf secPrf piiMaxPrf nullPrf
            decideTableQuality totalRows totalCols nullCells maxNullBps typeMismatches piiTotal secretKeyHits maxPiiFindings | True | True | True | True | True | True with (typeMismatches <= 0) proof typePrf
              decideTableQuality totalRows totalCols nullCells maxNullBps typeMismatches piiTotal secretKeyHits maxPiiFindings | True | True | True | True | True | True | False =
                QualityWarned "SCHEMA_TYPE_MISMATCH" "Mixed value types detected inside typed columns" colPrf secPrf piiMaxPrf nullPrf
              decideTableQuality totalRows totalCols nullCells maxNullBps typeMismatches piiTotal secretKeyHits maxPiiFindings | True | True | True | True | True | True | True =
                QualityPassed colPrf rowPrf secPrf piiZeroPrf nullPrf typePrf

public export
data LedgerBalanceProof :
  (debit : Integer) ->
  (credit : Integer) ->
  (assets : Integer) ->
  (liabilities : Integer) ->
  (equity : Integer) ->
  (hasDC : Bool) ->
  (hasBS : Bool) ->
  (tol : Integer) ->
  Type where
  BalanceInvalidTolerance :
    (0 negTol : (tol < 0) = True) ->
    LedgerBalanceProof debit credit assets liabilities equity hasDC hasBS tol
  BalanceNotApplicable :
    (0 tolOk : (tol < 0) = False) ->
    (0 noFin : hasAnyFinancial hasDC hasBS = False) ->
    LedgerBalanceProof debit credit assets liabilities equity hasDC hasBS tol
  BalanceMismatch :
    (code : String) ->
    (reason : String) ->
    (dcDiff : Integer) ->
    (bsDiff : Integer) ->
    LedgerBalanceProof debit credit assets liabilities equity hasDC hasBS tol
  BalanceVerified :
    (dcDiff : Integer) ->
    (bsDiff : Integer) ->
    (0 tolOk : (tol < 0) = False) ->
    (0 hasFin : hasAnyFinancial hasDC hasBS = True) ->
    (0 dcOk : dcBalanced hasDC debit credit tol = True) ->
    (0 bsOk : bsBalanced hasBS assets liabilities equity tol = True) ->
    LedgerBalanceProof debit credit assets liabilities equity hasDC hasBS tol

public export
decideLedgerBalance :
  (debit : Integer) ->
  (credit : Integer) ->
  (assets : Integer) ->
  (liabilities : Integer) ->
  (equity : Integer) ->
  (hasDC : Bool) ->
  (hasBS : Bool) ->
  (tol : Integer) ->
  LedgerBalanceProof debit credit assets liabilities equity hasDC hasBS tol
decideLedgerBalance debit credit assets liabilities equity hasDC hasBS tol with (tol < 0) proof negTol
  decideLedgerBalance debit credit assets liabilities equity hasDC hasBS tol | True =
    BalanceInvalidTolerance negTol
  decideLedgerBalance debit credit assets liabilities equity hasDC hasBS tol | False with (hasAnyFinancial hasDC hasBS) proof finPrf
    decideLedgerBalance debit credit assets liabilities equity hasDC hasBS tol | False | False =
      BalanceNotApplicable negTol finPrf
    decideLedgerBalance debit credit assets liabilities equity hasDC hasBS tol | False | True with (dcBalanced hasDC debit credit tol) proof dcPrf
      decideLedgerBalance debit credit assets liabilities equity hasDC hasBS tol | False | True | False =
        BalanceMismatch
          "DEBIT_CREDIT_IMBALANCE"
          "Exact-cent debit and credit totals do not balance within tolerance"
          (debit - credit)
          (assets - (liabilities + equity))
      decideLedgerBalance debit credit assets liabilities equity hasDC hasBS tol | False | True | True with (bsBalanced hasBS assets liabilities equity tol) proof bsPrf
        decideLedgerBalance debit credit assets liabilities equity hasDC hasBS tol | False | True | True | False =
          BalanceMismatch
            "BALANCE_SHEET_IMBALANCE"
            "Exact-cent accounting equation Assets = Liabilities + Equity failed"
            (debit - credit)
            (assets - (liabilities + equity))
        decideLedgerBalance debit credit assets liabilities equity hasDC hasBS tol | False | True | True | True =
          BalanceVerified
            (debit - credit)
            (assets - (liabilities + equity))
            negTol
            finPrf
            dcPrf
            bsPrf

public export
auditTableQualityInt :
  Integer -> Integer -> Integer -> Integer -> Integer ->
  Integer -> Integer -> Integer -> Integer -> Integer -> String
auditTableQualityInt rows cols nulls maxNullBps mismatches ssn ein ccLuhn secrets maxPii =
  let piiTotal = ssn + ein + ccLuhn in
  case decideTableQuality rows cols nulls maxNullBps mismatches piiTotal secrets maxPii of
    QualityFailed code reason =>
      "{\"verdict\":\"FAIL\",\"passed\":false,\"code\":\"" ++ code ++ "\",\"reason\":\"" ++ reason ++ "\",\"null_cells\":" ++ show nulls ++ ",\"pii_total\":" ++ show piiTotal ++ ",\"secret_hits\":" ++ show secrets ++ ",\"proof_erased\":true,\"totality\":\"total\"}"
    QualityWarned code reason _ _ _ _ =>
      "{\"verdict\":\"WARN\",\"passed\":true,\"code\":\"" ++ code ++ "\",\"reason\":\"" ++ reason ++ "\",\"null_cells\":" ++ show nulls ++ ",\"pii_total\":" ++ show piiTotal ++ ",\"secret_hits\":" ++ show secrets ++ ",\"proof_erased\":true,\"totality\":\"total\"}"
    QualityPassed _ _ _ _ _ _ =>
      "{\"verdict\":\"PASS\",\"passed\":true,\"code\":\"TABLE_QUALITY_OK\",\"reason\":\"Zero PII/secret leaks and schema null/type invariants verified\",\"null_cells\":" ++ show nulls ++ ",\"pii_total\":0,\"secret_hits\":0,\"proof_erased\":true,\"totality\":\"total\"}"

public export
verifyFinancialBalanceInt :
  Integer -> Integer -> Integer -> Integer -> Integer ->
  Integer -> Integer -> Integer -> String
verifyFinancialBalanceInt debit credit assets liabilities equity hasDCInt hasBSInt tol =
  case decideLedgerBalance debit credit assets liabilities equity (hasDCInt /= 0) (hasBSInt /= 0) tol of
    BalanceInvalidTolerance _ =>
      "{\"status\":\"INVALID_TOLERANCE\",\"applicable\":false,\"balanced\":false,\"dc_diff_cents\":0,\"bs_diff_cents\":0,\"proof_erased\":true,\"totality\":\"total\"}"
    BalanceNotApplicable _ _ =>
      "{\"status\":\"NOT_APPLICABLE\",\"applicable\":false,\"balanced\":true,\"dc_diff_cents\":0,\"bs_diff_cents\":0,\"proof_erased\":true,\"totality\":\"total\"}"
    BalanceMismatch code reason dcDiff bsDiff =>
      "{\"status\":\"" ++ code ++ "\",\"applicable\":true,\"balanced\":false,\"reason\":\"" ++ reason ++ "\",\"dc_diff_cents\":" ++ show dcDiff ++ ",\"bs_diff_cents\":" ++ show bsDiff ++ ",\"proof_erased\":true,\"totality\":\"total\"}"
    BalanceVerified dcDiff bsDiff _ _ _ _ =>
      "{\"status\":\"VERIFIED_BALANCED\",\"applicable\":true,\"balanced\":true,\"reason\":\"Exact-cent financial totals verified\",\"dc_diff_cents\":" ++ show dcDiff ++ ",\"bs_diff_cents\":" ++ show bsDiff ++ ",\"proof_erased\":true,\"totality\":\"total\"}"
