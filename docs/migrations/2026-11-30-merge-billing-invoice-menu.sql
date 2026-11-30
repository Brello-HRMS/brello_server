-- Merge Billing "Payment History" into unified "Invoice" menu item.
-- Idempotent migration for existing databases.

UPDATE modules
SET status = 'DELETED',
    deleted_at = NOW(),
    updated_at = NOW()
WHERE code IN ('BILLING_HISTORY', 'BILLING_PAYMENT')
   OR path IN ('/billing/payments', '/admin/billing/history');
