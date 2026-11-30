-- Admin can mark a booking Paid: a real request_status, distinct from "quoted" (Payment / awaiting).
ALTER TYPE "public"."request_status" ADD VALUE IF NOT EXISTS 'paid';
