-- Allowances & financial reporting: medical allowance per department, company-wide food/travel allowances (office days
-- only), work arrangement per employee, tax-flagged deductions, other company income/expenses. Existing data is kept.
CREATE TABLE "company_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"type" text NOT NULL,
	"category" text NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"date" date NOT NULL,
	"description" text,
	"department_id" uuid,
	"recorded_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "departments" ADD COLUMN "medical_allowance_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "departments" ADD COLUMN "medical_allowance_amount" numeric(14, 2) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "departments" ADD COLUMN "medical_allowance_min_months" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "work_arrangement" text DEFAULT 'OFFICE' NOT NULL;--> statement-breakpoint
ALTER TABLE "salary_components" ADD COLUMN "is_tax" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "company_entries" ADD CONSTRAINT "company_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_entries" ADD CONSTRAINT "company_entries_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "company_entries_tenant_date_idx" ON "company_entries" USING btree ("tenant_id","date");--> statement-breakpoint
-- Per company (row-level security is forced, so each company is handled inside its own tenant setting):
--  1. deductions whose code/label say "tax" are flagged as tax,
--  2. the old per-department food rule becomes the company-wide food allowance (highest active daily amount, so nobody
--     who had food allowance gets less), and
--  3. HR gets "View financial reports"; Operations gets that and "Record company income & expenses".
DO $$
DECLARE t record; r record;
BEGIN
  FOR t IN SELECT id, settings FROM tenants LOOP
    PERFORM set_config('app.tenant_id', t.id::text, true);
    UPDATE salary_components SET is_tax = true
      WHERE kind = 'DEDUCTION' AND (code ILIKE '%TAX%' OR label ~* '\mtax\M');
    SELECT f.daily_amount, f.min_worked_minutes, f.exclude_early_leave INTO r
      FROM food_allowance_rules f JOIN departments d ON d.id = f.department_id
      WHERE f.is_active AND d.food_allowance_enabled
      ORDER BY f.daily_amount DESC LIMIT 1;
    IF FOUND AND NOT (t.settings ? 'allowances') THEN
      UPDATE tenants SET settings = settings || jsonb_build_object('allowances', jsonb_build_object(
        'food', jsonb_build_object('enabled', true, 'dailyAmount', r.daily_amount, 'minWorkedMinutes', r.min_worked_minutes, 'excludeEarlyLeave', r.exclude_early_leave),
        'travel', jsonb_build_object('enabled', false, 'dailyAmount', 0, 'minWorkedMinutes', 240, 'excludeEarlyLeave', false)))
      WHERE id = t.id;
    END IF;
    INSERT INTO role_permissions (tenant_id, role, permission)
    VALUES (t.id, 'HR', 'finance.read'), (t.id, 'OPERATIONS', 'finance.read'), (t.id, 'OPERATIONS', 'finance.manage')
    ON CONFLICT DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
