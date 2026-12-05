-- HR letters & emails (plan module HR_LETTERS): each company's own letter/email templates and the register of issued
-- letters. Existing data is not changed. Companies only get access when their plan (or the Super Admin) adds the module.
CREATE TABLE "issued_letters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"reference_no" text NOT NULL,
	"template_id" uuid,
	"template_name" text NOT NULL,
	"category" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"values" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"pdf_file_id" uuid,
	"document_id" uuid,
	"email_to" text NOT NULL,
	"email_subject" text NOT NULL,
	"email_body" text NOT NULL,
	"email_status" text DEFAULT 'QUEUED' NOT NULL,
	"email_attempts" integer DEFAULT 0 NOT NULL,
	"email_sent_at" timestamp with time zone,
	"email_error" text,
	"request_key" text NOT NULL,
	"issued_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "letter_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"key" text,
	"name" text NOT NULL,
	"category" text NOT NULL,
	"document_category" text DEFAULT 'OTHER_EMPLOYMENT' NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"email_subject" text NOT NULL,
	"email_body" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"updated_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "issued_letters" ADD CONSTRAINT "issued_letters_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issued_letters" ADD CONSTRAINT "issued_letters_template_id_letter_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."letter_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issued_letters" ADD CONSTRAINT "issued_letters_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issued_letters" ADD CONSTRAINT "issued_letters_pdf_file_id_files_id_fk" FOREIGN KEY ("pdf_file_id") REFERENCES "public"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issued_letters" ADD CONSTRAINT "issued_letters_document_id_employee_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."employee_documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "letter_templates" ADD CONSTRAINT "letter_templates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "issued_letters_tenant_request_uq" ON "issued_letters" USING btree ("tenant_id","request_key");--> statement-breakpoint
CREATE UNIQUE INDEX "issued_letters_tenant_ref_uq" ON "issued_letters" USING btree ("tenant_id","reference_no");--> statement-breakpoint
CREATE INDEX "issued_letters_employee_idx" ON "issued_letters" USING btree ("employee_id","created_at");--> statement-breakpoint
CREATE INDEX "issued_letters_tenant_time_idx" ON "issued_letters" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "letter_templates_tenant_key_uq" ON "letter_templates" USING btree ("tenant_id","key");--> statement-breakpoint
-- New permissions for existing companies' HR and Operations roles (Company Admins always have every permission).
-- role_permissions has forced row-level security, so each company is handled inside its own tenant setting.
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', t.id::text, true);
    INSERT INTO role_permissions (tenant_id, role, permission)
    SELECT t.id, r.role, p.permission
    FROM (VALUES ('HR'), ('OPERATIONS')) AS r(role), (VALUES ('letters.issue'), ('letters.templates.manage')) AS p(permission)
    ON CONFLICT DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
