ALTER TYPE "public"."request_status" ADD VALUE 'paid' BEFORE 'completed';--> statement-breakpoint
CREATE TABLE "addon_stock" (
	"key" text PRIMARY KEY NOT NULL,
	"on_hand" integer DEFAULT 0 NOT NULL,
	"supplier_id" uuid
);
--> statement-breakpoint
CREATE TABLE "addon_suppliers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"email" text,
	"phone" text,
	"notes" text
);
--> statement-breakpoint
CREATE TABLE "admin_password_resets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"admin_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_password_resets_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "booking_charges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"kind" text DEFAULT 'close_protection' NOT NULL,
	"description" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"vat_basis_points" integer DEFAULT 2100 NOT NULL,
	"billing" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"accepted_at" timestamp with time zone,
	"moneybird_id" text,
	"invoice_number" text,
	"invoice_state" text,
	"invoice_url" text,
	"invoiced_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"last_error" text,
	"claimed_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelled_by" uuid,
	"cancelled_at" timestamp with time zone,
	CONSTRAINT "booking_charges_amount_check" CHECK ("booking_charges"."amount_cents" > 0),
	CONSTRAINT "booking_charges_billing_check" CHECK ("booking_charges"."billing" in ('balance', 'separate')),
	CONSTRAINT "booking_charges_status_check" CHECK ("booking_charges"."status" in ('active', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "corporate_audit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"admin_id" uuid,
	"field" text NOT NULL,
	"before" text,
	"after" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "corporate_bookers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"name" text NOT NULL,
	"email" text,
	"phone" text,
	"position" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "custom_email_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "driver_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"driver_id" uuid NOT NULL,
	"vehicle_id" text NOT NULL,
	"start_time" timestamp with time zone NOT NULL,
	"end_time" timestamp with time zone NOT NULL,
	"is_entire_shift" boolean DEFAULT false NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "driver_assignments_window" CHECK ("driver_assignments"."end_time" > "driver_assignments"."start_time")
);
--> statement-breakpoint
CREATE TABLE "driver_break_blocks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"driver_id" uuid NOT NULL,
	"shift_id" uuid,
	"start_time" timestamp with time zone NOT NULL,
	"end_time" timestamp with time zone NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "driver_break_blocks_window" CHECK ("driver_break_blocks"."end_time" > "driver_break_blocks"."start_time")
);
--> statement-breakpoint
CREATE TABLE "driver_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"driver_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"path" text NOT NULL,
	"file_name" text NOT NULL,
	"size" integer NOT NULL,
	"content_type" text NOT NULL,
	"uploaded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "driver_documents_path_unique" UNIQUE("path"),
	CONSTRAINT "driver_documents_kind_known" CHECK ("driver_documents"."kind" in ('photo', 'kiwafront', 'kiwaback', 'zzpagreement', 'permit', 'ondernemerskaart', 'insurance'))
);
--> statement-breakpoint
CREATE TABLE "driver_vehicles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"driver_id" uuid NOT NULL,
	"make" text NOT NULL,
	"model" text,
	"colour" text,
	"plate" text NOT NULL,
	"passengers" integer,
	"luggage" integer,
	"apk_expiry" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "email_templates" (
	"key" text PRIMARY KEY NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
CREATE TABLE "introducer_commission_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"introducer_id" uuid NOT NULL,
	"month" text NOT NULL,
	"net_cents" integer NOT NULL,
	"commission_cents" integer NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_by" uuid
);
--> statement-breakpoint
CREATE TABLE "introducers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"email" text,
	"phone" text,
	"company" text,
	"notes" text,
	"start_date" date,
	"commission_percent" integer DEFAULT 10 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"last_invoice_requested_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "marketing_contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text,
	"source" text NOT NULL,
	"source_ref" text,
	"status" text DEFAULT 'subscribed' NOT NULL,
	"consented_at" timestamp with time zone,
	"unsubscribed_at" timestamp with time zone,
	"sync_pending" boolean DEFAULT true NOT NULL,
	"synced_at" timestamp with time zone,
	"sync_error" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "marketing_contacts_status_check" CHECK ("marketing_contacts"."status" in ('subscribed', 'unsubscribed', 'suppressed'))
);
--> statement-breakpoint
CREATE TABLE "protection_companies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"contact_name" text,
	"email" text,
	"phone" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "terms_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc" text DEFAULT 'terms' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"version" text NOT NULL,
	"body" text NOT NULL,
	"effective_on" date,
	"saved_by" uuid,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_by" uuid,
	"published_at" timestamp with time zone,
	CONSTRAINT "terms_versions_doc_check" CHECK ("terms_versions"."doc" in ('terms', 'privacy')),
	CONSTRAINT "terms_versions_status_check" CHECK ("terms_versions"."status" in ('draft', 'published'))
);
--> statement-breakpoint
CREATE TABLE "vehicle_financials" (
	"vehicle_id" text PRIMARY KEY NOT NULL,
	"catalogue_value" numeric(12, 2) DEFAULT '0' NOT NULL,
	"purchase_price" numeric(12, 2) DEFAULT '0' NOT NULL,
	"lease_monthly_cost" numeric(12, 2) DEFAULT '0' NOT NULL,
	"battery_capacity_kwh" numeric(8, 2) DEFAULT '0' NOT NULL,
	"efficiency_kwh_per_100km" numeric(8, 2) DEFAULT '0' NOT NULL,
	"charging_rate_eur_per_kwh" numeric(8, 4) DEFAULT '0' NOT NULL,
	"insurance_monthly" numeric(12, 2) DEFAULT '0' NOT NULL,
	"standard_mrb_annual" numeric(12, 2) DEFAULT '0' NOT NULL,
	"annual_km_estimate" integer DEFAULT 0 NOT NULL,
	"registration_date" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vehicle_financials_nonneg" CHECK ("vehicle_financials"."catalogue_value" >= 0 and "vehicle_financials"."purchase_price" >= 0 and "vehicle_financials"."lease_monthly_cost" >= 0 and "vehicle_financials"."battery_capacity_kwh" >= 0 and "vehicle_financials"."efficiency_kwh_per_100km" >= 0 and "vehicle_financials"."charging_rate_eur_per_kwh" >= 0 and "vehicle_financials"."insurance_monthly" >= 0 and "vehicle_financials"."standard_mrb_annual" >= 0 and "vehicle_financials"."annual_km_estimate" >= 0)
);
--> statement-breakpoint
CREATE TABLE "vehicle_services" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vehicle_id" text NOT NULL,
	"service_type" text NOT NULL,
	"service_date" date NOT NULL,
	"notes" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "corporate_challenges" ALTER COLUMN "contact_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "admin_users" ADD COLUMN "totp_secret" text;--> statement-breakpoint
ALTER TABLE "admin_users" ADD COLUMN "totp_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "admin_users" ADD COLUMN "role" text DEFAULT 'staff' NOT NULL;--> statement-breakpoint
ALTER TABLE "admin_users" ADD COLUMN "permissions" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "concierge_conversations" ADD COLUMN "visitor_name" text;--> statement-breakpoint
ALTER TABLE "concierge_conversations" ADD COLUMN "visitor_email" text;--> statement-breakpoint
ALTER TABLE "concierge_conversations" ADD COLUMN "follow_up" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "concierge_conversations" ADD COLUMN "channel" text DEFAULT 'web' NOT NULL;--> statement-breakpoint
ALTER TABLE "corporate_challenges" ADD COLUMN "pending_signup" jsonb;--> statement-breakpoint
ALTER TABLE "corporate_contacts" ADD COLUMN "preferred_contact" text;--> statement-breakpoint
ALTER TABLE "corporate_contacts" ADD COLUMN "payment_terms_days" integer;--> statement-breakpoint
ALTER TABLE "corporate_contacts" ADD COLUMN "requested_payment_terms_days" integer;--> statement-breakpoint
ALTER TABLE "corporate_contacts" ADD COLUMN "preferred_vehicle" text;--> statement-breakpoint
ALTER TABLE "corporate_contacts" ADD COLUMN "preferences" text;--> statement-breakpoint
ALTER TABLE "corporate_contacts" ADD COLUMN "account_manager_id" uuid;--> statement-breakpoint
ALTER TABLE "corporate_contacts" ADD COLUMN "introducer_id" uuid;--> statement-breakpoint
ALTER TABLE "corporate_contacts" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "driver_shifts" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "driver_shifts" ADD COLUMN "vehicle_id" text;--> statement-breakpoint
ALTER TABLE "driver_shifts" ADD COLUMN "break_minutes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "address" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "date_of_birth" date;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "emergency_name" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "emergency_phone" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "driver_type" text DEFAULT 'agency' NOT NULL;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "account_status" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "status_note" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "languages" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "bio" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "security_trained" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "licence_number" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "licence_country" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "licence_expiry" date;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "cat_b" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "cat_be_code96" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "cat_d_code95" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "code95_expiry" date;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "no_private_codes" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "kiwa_card_number" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "kiwa_card_type" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "cdt_checked_on" date;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "vog_issued_on" date;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "vog_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "medical_status" text DEFAULT 'missing' NOT NULL;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "agency_name" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "agency_contact" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "agency_contract_ref" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "agency_rate_tier" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "timesheet_id" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "ev_induction" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "trailer_induction" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "authorised_models" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "trade_name" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "kvk" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "btw_id" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "iban" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "permit_number" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "permit_expiry" date;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "ondernemerskaart_number" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "ondernemerskaart_expiry" date;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "insurer" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "insurance_policy" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "quote_requests" ADD COLUMN "invoice_terms_days" integer;--> statement-breakpoint
ALTER TABLE "quote_requests" ADD COLUMN "hear_about" text;--> statement-breakpoint
ALTER TABLE "quote_requests" ADD COLUMN "marketing_consent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "quote_requests" ADD COLUMN "terms_version" text;--> statement-breakpoint
ALTER TABLE "quote_requests" ADD COLUMN "close_protection" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "quote_requests" ADD COLUMN "security_notes" text;--> statement-breakpoint
ALTER TABLE "quote_requests" ADD COLUMN "protection_company_id" uuid;--> statement-breakpoint
ALTER TABLE "vehicles" ADD COLUMN "included_km_per_hour" integer;--> statement-breakpoint
ALTER TABLE "vehicles" ADD COLUMN "corporate_rate_per_km" integer;--> statement-breakpoint
ALTER TABLE "vehicles" ADD COLUMN "public_rate_per_km" integer;--> statement-breakpoint
ALTER TABLE "vehicles" ADD COLUMN "model_key" text;--> statement-breakpoint
ALTER TABLE "addon_stock" ADD CONSTRAINT "addon_stock_supplier_id_addon_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."addon_suppliers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_password_resets" ADD CONSTRAINT "admin_password_resets_admin_id_admin_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_charges" ADD CONSTRAINT "booking_charges_request_id_quote_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."quote_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_charges" ADD CONSTRAINT "booking_charges_created_by_admin_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_charges" ADD CONSTRAINT "booking_charges_cancelled_by_admin_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "corporate_audit" ADD CONSTRAINT "corporate_audit_contact_id_corporate_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."corporate_contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "corporate_audit" ADD CONSTRAINT "corporate_audit_admin_id_admin_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "corporate_bookers" ADD CONSTRAINT "corporate_bookers_contact_id_corporate_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."corporate_contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_email_templates" ADD CONSTRAINT "custom_email_templates_created_by_admin_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "driver_assignments" ADD CONSTRAINT "driver_assignments_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."drivers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "driver_assignments" ADD CONSTRAINT "driver_assignments_vehicle_id_vehicles_id_fk" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "driver_break_blocks" ADD CONSTRAINT "driver_break_blocks_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."drivers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "driver_break_blocks" ADD CONSTRAINT "driver_break_blocks_shift_id_driver_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."driver_shifts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "driver_documents" ADD CONSTRAINT "driver_documents_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."drivers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "driver_documents" ADD CONSTRAINT "driver_documents_uploaded_by_admin_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "driver_vehicles" ADD CONSTRAINT "driver_vehicles_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."drivers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_templates" ADD CONSTRAINT "email_templates_updated_by_admin_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "introducer_commission_requests" ADD CONSTRAINT "introducer_commission_requests_introducer_id_introducers_id_fk" FOREIGN KEY ("introducer_id") REFERENCES "public"."introducers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "introducer_commission_requests" ADD CONSTRAINT "introducer_commission_requests_sent_by_admin_users_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terms_versions" ADD CONSTRAINT "terms_versions_saved_by_admin_users_id_fk" FOREIGN KEY ("saved_by") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terms_versions" ADD CONSTRAINT "terms_versions_published_by_admin_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicle_financials" ADD CONSTRAINT "vehicle_financials_vehicle_id_vehicles_id_fk" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicle_services" ADD CONSTRAINT "vehicle_services_vehicle_id_vehicles_id_fk" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicle_services" ADD CONSTRAINT "vehicle_services_created_by_admin_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_password_resets_admin_idx" ON "admin_password_resets" USING btree ("admin_id");--> statement-breakpoint
CREATE INDEX "admin_password_resets_expires_idx" ON "admin_password_resets" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "booking_charges_request_idx" ON "booking_charges" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "corporate_audit_contact_idx" ON "corporate_audit" USING btree ("contact_id","created_at");--> statement-breakpoint
CREATE INDEX "corporate_bookers_contact_idx" ON "corporate_bookers" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "driver_assignments_driver_start_idx" ON "driver_assignments" USING btree ("driver_id","start_time");--> statement-breakpoint
CREATE INDEX "driver_assignments_vehicle_start_idx" ON "driver_assignments" USING btree ("vehicle_id","start_time");--> statement-breakpoint
CREATE INDEX "driver_break_blocks_driver_start_idx" ON "driver_break_blocks" USING btree ("driver_id","start_time");--> statement-breakpoint
CREATE INDEX "driver_break_blocks_shift_idx" ON "driver_break_blocks" USING btree ("shift_id");--> statement-breakpoint
CREATE UNIQUE INDEX "driver_documents_driver_kind_idx" ON "driver_documents" USING btree ("driver_id","kind");--> statement-breakpoint
CREATE INDEX "driver_documents_uploaded_by_idx" ON "driver_documents" USING btree ("uploaded_by");--> statement-breakpoint
CREATE INDEX "driver_vehicles_driver_idx" ON "driver_vehicles" USING btree ("driver_id");--> statement-breakpoint
CREATE INDEX "introducer_commission_requests_month_idx" ON "introducer_commission_requests" USING btree ("introducer_id","month");--> statement-breakpoint
CREATE INDEX "introducer_commission_requests_sent_by_idx" ON "introducer_commission_requests" USING btree ("sent_by");--> statement-breakpoint
CREATE UNIQUE INDEX "marketing_contacts_email_key" ON "marketing_contacts" USING btree ("email");--> statement-breakpoint
CREATE INDEX "marketing_contacts_status_idx" ON "marketing_contacts" USING btree ("status");--> statement-breakpoint
CREATE INDEX "terms_versions_saved_at_idx" ON "terms_versions" USING btree ("saved_at");--> statement-breakpoint
CREATE UNIQUE INDEX "terms_versions_doc_version_key" ON "terms_versions" USING btree ("doc","version");--> statement-breakpoint
CREATE INDEX "terms_versions_live_idx" ON "terms_versions" USING btree ("doc","status","published_at");--> statement-breakpoint
CREATE INDEX "vehicle_services_date_idx" ON "vehicle_services" USING btree ("service_date");--> statement-breakpoint
CREATE UNIQUE INDEX "vehicle_services_vehicle_day_key" ON "vehicle_services" USING btree ("vehicle_id","service_date");--> statement-breakpoint
ALTER TABLE "corporate_contacts" ADD CONSTRAINT "corporate_contacts_account_manager_id_admin_users_id_fk" FOREIGN KEY ("account_manager_id") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "corporate_contacts" ADD CONSTRAINT "corporate_contacts_introducer_id_introducers_id_fk" FOREIGN KEY ("introducer_id") REFERENCES "public"."introducers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_requests" ADD CONSTRAINT "quote_requests_protection_company_id_protection_companies_id_fk" FOREIGN KEY ("protection_company_id") REFERENCES "public"."protection_companies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "quote_requests_protection_company_idx" ON "quote_requests" USING btree ("protection_company_id");--> statement-breakpoint
ALTER TABLE "corporate_contacts" ADD CONSTRAINT "corporate_contacts_payment_terms" CHECK ("corporate_contacts"."payment_terms_days" is null or "corporate_contacts"."payment_terms_days" in (7, 14, 30));--> statement-breakpoint
ALTER TABLE "corporate_contacts" ADD CONSTRAINT "corporate_contacts_preferred" CHECK ("corporate_contacts"."preferred_contact" is null or "corporate_contacts"."preferred_contact" in ('email', 'phone', 'whatsapp'));--> statement-breakpoint
ALTER TABLE "corporate_contacts" ADD CONSTRAINT "corporate_contacts_requested_terms" CHECK ("corporate_contacts"."requested_payment_terms_days" is null or "corporate_contacts"."requested_payment_terms_days" in (7, 14, 30));--> statement-breakpoint
ALTER TABLE "driver_shifts" ADD CONSTRAINT "driver_shifts_status_known" CHECK ("driver_shifts"."status" in ('active', 'completed', 'auto_closed'));--> statement-breakpoint
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_type_known" CHECK ("drivers"."driver_type" in ('agency', 'freelance'));--> statement-breakpoint
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_status_known" CHECK ("drivers"."account_status" in ('active', 'pending', 'suspended'));--> statement-breakpoint
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_medical_known" CHECK ("drivers"."medical_status" in ('missing', 'submitted', 'approved'));--> statement-breakpoint
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_kiwa_type_known" CHECK ("drivers"."kiwa_card_type" is null or "drivers"."kiwa_card_type" in ('full', 'limited'));--> statement-breakpoint
ALTER TABLE "quote_requests" ADD CONSTRAINT "quote_requests_invoice_terms" CHECK ("quote_requests"."invoice_terms_days" is null or "quote_requests"."invoice_terms_days" in (7, 14, 30));--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_included_km_nonneg" CHECK ("vehicles"."included_km_per_hour" is null or "vehicles"."included_km_per_hour" >= 0);--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_km_rates_nonneg" CHECK (("vehicles"."corporate_rate_per_km" is null or "vehicles"."corporate_rate_per_km" >= 0) and ("vehicles"."public_rate_per_km" is null or "vehicles"."public_rate_per_km" >= 0));