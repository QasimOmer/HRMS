ALTER TABLE "late_deductions" ADD COLUMN "current_step" text;--> statement-breakpoint
-- Pending late deductions join the approval workflow at the HR step (they then show in the Approvals inbox).
UPDATE late_deductions SET current_step = 'HR' WHERE status = 'PENDING' AND current_step IS NULL;
