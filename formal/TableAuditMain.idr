module TableAuditMain

import TableAuditCore

%default total

main : IO ()
main = do
  putStrLn (auditTableQualityInt 100 5 10 2000 0 0 0 0 0 0)
  putStrLn (auditTableQualityInt 100 5 10 2000 0 1 0 0 0 0)
  putStrLn (auditTableQualityInt 100 5 10 2000 0 0 0 0 1 0)
  putStrLn (auditTableQualityInt 100 5 10 2000 3 0 0 0 0 0)
  putStrLn (verifyFinancialBalanceInt 50000 50000 120000 45000 75000 1 1 0)
  putStrLn (verifyFinancialBalanceInt 50000 49999 120000 45000 75000 1 1 0)
  putStrLn (verifyFinancialBalanceInt 50000 50000 120000 45000 74000 1 1 0)
  putStrLn (verifyFinancialBalanceInt 0 0 0 0 0 0 0 0)
