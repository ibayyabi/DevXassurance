-- ---------------------------------------------------------------------------
-- 0001_pure_postgres_init.sql
--
-- Pure PostgreSQL 16 baseline for DevXassurance (no Supabase dependencies).
--
-- Consolidated from supabase/migrations/202606080001..202611260007 (39 public
-- tables, enums, indexes, constraints, triggers, RPC functions) plus the
-- 202611270001 supporting-confirmation trigger fix from the
-- t3/assessment-followup-fixes branch.
--
-- Supabase-only constructs removed, per the pure-PostgreSQL migration:
--   * auth.users FK            -> public.app_users (local credentials table)
--   * auth.uid() in RPC bodies -> public.current_app_user_id() reading the
--                                  per-transaction GUC app.current_user_id
--                                  (set by src/lib/db/pool.ts)
--   * storage.objects          -> public.storage_objects, a MinIO object
--                                  registry maintained by src/lib/storage/minio.ts
--   * all CREATE POLICY / ROW LEVEL SECURITY statements (authorization is
--     enforced server-side via src/lib/db/authz.ts and RPC guards)
--   * triggers on storage.objects (replaced by signalStorageObjectChanged)
--   * GRANT/REVOKE to anon/authenticated/service_role (no Supabase roles)
--
-- publish_assurance_assessment_snapshot applies the blocking-only gaps rule:
-- informational gaps (evidence_role_supporting,
-- superseded_by_newer_confirmed_period) are excluded from the 'complete'
-- requirement; any other gap still forces a partial snapshot.
--
-- Runs cleanly from scratch on stock postgres:16-alpine.
-- ---------------------------------------------------------------------------

create extension if not exists pgcrypto;

-- Function bodies may reference functions defined later in this file, exactly
-- like a pg_dump restore does.
set check_function_bodies = false;

-- ---------------------------------------------------------------------------
-- App auth: local users + opaque session tokens (src/lib/auth/*).
-- ---------------------------------------------------------------------------
create table public.app_users (
  id uuid primary key default gen_random_uuid(),
  email text unique not null,
  password_hash text not null,
  full_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.app_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.app_users(id) on delete cascade,
  token_hash text unique not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index app_sessions_user_id_idx on public.app_sessions(user_id);
create index app_sessions_expires_at_idx on public.app_sessions(expires_at);

-- Session-scoped actor identity for RPC guards. The DB layer sets
-- SET LOCAL app.current_user_id = '<uuid>' inside each transaction; without
-- it, RPCs that guard on the caller see NULL and reject (fail closed).
create function public.current_app_user_id()
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  session_value text;
begin
  session_value := current_setting('app.current_user_id', true);
  if session_value is null or session_value = '' then
    return null;
  end if;
  begin
    return session_value::uuid;
  exception
    when invalid_text_representation then
      return null;
  end;
end;
$$;

-- ---------------------------------------------------------------------------
-- MinIO object registry (replaces Supabase storage.objects reads in RPCs).
-- Rows are written by src/lib/storage/minio.ts on put/delete.
-- ---------------------------------------------------------------------------
create table public.storage_objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text not null,
  name text not null,
  owner uuid,
  owner_id text,
  metadata jsonb,
  version text,
  level integer,
  path_tokens text[],
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  last_accessed_at timestamptz default now(),
  unique (bucket_id, name)
);

--
-- Name: action_priority; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.action_priority AS ENUM (
    'low',
    'medium',
    'high'
);

--
-- Name: action_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.action_status AS ENUM (
    'open',
    'in_progress',
    'completed',
    'deferred'
);

--
-- Name: alert_severity; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.alert_severity AS ENUM (
    'low',
    'medium',
    'high',
    'critical'
);

--
-- Name: anomaly_category; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.anomaly_category AS ENUM (
    'cost',
    'schedule',
    'risk',
    'governance',
    'scope',
    'accountability'
);

--
-- Name: anomaly_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.anomaly_status AS ENUM (
    'open',
    'reviewed',
    'false_positive',
    'action_created',
    'dismissed'
);

--
-- Name: assistant_message_role; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.assistant_message_role AS ENUM (
    'user',
    'assistant'
);

--
-- Name: document_processing_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.document_processing_status AS ENUM (
    'uploaded',
    'queued',
    'processing',
    'needs_review',
    'completed',
    'failed',
    'cancelled'
);

--
-- Name: document_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.document_type AS ENUM (
    'progress_report',
    'meeting_minutes',
    'risk_register',
    'issue_log',
    'schedule',
    'cost_report',
    'approval',
    'claim',
    'change_record',
    'governance_reference',
    'unknown',
    'project_plan',
    'approved_baseline',
    'procurement_request',
    'decision_record',
    'technical_reference',
    'proposal',
    'other'
);

--
-- Name: evidence_absence_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.evidence_absence_type AS ENUM (
    'not_found_in_evidence',
    'confirmed_missing',
    'not_applicable'
);

--
-- Name: extracted_fact_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.extracted_fact_type AS ENUM (
    'risk',
    'issue',
    'milestone',
    'decision',
    'owner_action'
);

--
-- Name: fact_confirmation_state; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.fact_confirmation_state AS ENUM (
    'ai_extracted',
    'user_confirmed',
    'user_edited',
    'user_rejected'
);

--
-- Name: health_dimension; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.health_dimension AS ENUM (
    'overall',
    'schedule',
    'cost',
    'risk',
    'governance',
    'audit_readiness'
);

--
-- Name: health_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.health_status AS ENUM (
    'green',
    'amber',
    'red',
    'insufficient_evidence'
);

--
-- Name: project_role; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.project_role AS ENUM (
    'admin',
    'pmc_consultant',
    'pmo_reviewer',
    'project_manager',
    'sponsor',
    'steering_committee'
);

--
-- Name: report_export_format; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.report_export_format AS ENUM (
    'pdf',
    'docx'
);

--
-- Name: report_review_state; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.report_review_state AS ENUM (
    'draft_ai_generated',
    'user_edited',
    'reviewed',
    'exported',
    'export_failed'
);

--
-- Name: report_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.report_type AS ENUM (
    'executive_summary',
    'assurance_report',
    'governance_gap_report',
    'risk_issue_summary'
);



--
-- Name: assurance_cost_observation_fingerprint(text, text, numeric, text, text, text, integer, text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_cost_observation_fingerprint(p_measure text, p_source_value text, p_normalized_amount numeric, p_currency text, p_scope_level text, p_scope_label text, p_chunk_index integer, p_excerpt text, p_source_location jsonb) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
  select encode(sha256(convert_to(jsonb_build_object(
    'measure', p_measure, 'source_value', p_source_value,
    'normalized_amount', p_normalized_amount, 'currency', p_currency,
    'scope_level', p_scope_level, 'scope_label', p_scope_label,
    'evidence_chunk_index', p_chunk_index, 'excerpt', p_excerpt,
    'source_location', p_source_location
  )::text, 'UTF8')), 'hex');
$$;

--
-- Name: assurance_observation_fingerprint(jsonb, integer, text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_observation_fingerprint(p_observation jsonb, p_chunk_index integer, p_excerpt text, p_source_location jsonb) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
  select encode(sha256(convert_to(jsonb_build_object(
    'observation', p_observation,
    'evidence_chunk_index', p_chunk_index,
    'excerpt', p_excerpt,
    'source_location', p_source_location
  )::text, 'UTF8')), 'hex');
$$;



--
-- Name: ai_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    document_id uuid,
    job_type text NOT NULL,
    status public.document_processing_status DEFAULT 'queued'::public.document_processing_status NOT NULL,
    error_code text,
    error_message text,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    attempt_count integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 3 NOT NULL,
    claimed_at timestamp with time zone,
    lease_expires_at timestamp with time zone,
    completed_at timestamp with time zone,
    available_at timestamp with time zone DEFAULT now() NOT NULL,
    claim_token uuid,
    CONSTRAINT ai_jobs_attempt_count_check CHECK ((attempt_count >= 0)),
    CONSTRAINT ai_jobs_max_attempts_check CHECK (((max_attempts >= 1) AND (max_attempts <= 10)))
);

--
-- Name: assurance_reviews; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assurance_reviews (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    reporting_period date NOT NULL,
    title text NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    current_step text DEFAULT 'evidence'::text NOT NULL,
    created_by uuid NOT NULL,
    reviewed_by uuid,
    analysis_error text,
    analysis_metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    approved_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    cutoff_precision text DEFAULT 'month'::text NOT NULL,
    CONSTRAINT assurance_reviews_current_step_check CHECK ((current_step = ANY (ARRAY['evidence'::text, 'analysis'::text, 'findings'::text, 'actions'::text, 'report'::text]))),
    CONSTRAINT assurance_reviews_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'evidence_ready'::text, 'analyzing'::text, 'findings_ready'::text, 'report_draft'::text, 'approved'::text, 'analysis_failed'::text])))
);

--
-- Name: anomalies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.anomalies (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    affected_fact_id uuid,
    evidence_link_id uuid,
    category public.anomaly_category NOT NULL,
    missing_field text,
    severity public.alert_severity NOT NULL,
    status public.anomaly_status DEFAULT 'open'::public.anomaly_status NOT NULL,
    title text NOT NULL,
    affected_item text NOT NULL,
    explanation text NOT NULL,
    impact text NOT NULL,
    impact_rating text NOT NULL,
    recommended_action text NOT NULL,
    suggested_owners text[] DEFAULT '{}'::text[] NOT NULL,
    evidence_count integer DEFAULT 0 NOT NULL,
    absence_type public.evidence_absence_type DEFAULT 'not_applicable'::public.evidence_absence_type NOT NULL,
    rationale text NOT NULL,
    source_path text,
    reviewed_at timestamp with time zone,
    reviewed_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    ai_job_id uuid,
    CONSTRAINT anomalies_evidence_count_check CHECK ((evidence_count >= 0))
);

--
-- Name: assistant_interactions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assistant_interactions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    user_id uuid NOT NULL,
    question text NOT NULL,
    answer text NOT NULL,
    insufficient_evidence boolean DEFAULT false NOT NULL,
    evidence_links jsonb DEFAULT '[]'::jsonb NOT NULL,
    inferred_claims text[] DEFAULT '{}'::text[] NOT NULL,
    recommended_action_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    assurance_review_id uuid,
    conversation_id uuid
);

--
-- Name: assurance_actions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assurance_actions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    review_id uuid NOT NULL,
    finding_id uuid,
    title text NOT NULL,
    owner_name text,
    due_date date,
    priority text DEFAULT 'medium'::text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT assurance_actions_priority_check CHECK ((priority = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text]))),
    CONSTRAINT assurance_actions_status_check CHECK ((status = ANY (ARRAY['open'::text, 'in_progress'::text, 'completed'::text, 'deferred'::text])))
);

--
-- Name: assurance_assessment_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assurance_assessment_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    cutoff date NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    generation bigint DEFAULT 1 NOT NULL,
    published_generation bigint,
    reason text,
    attempt_count integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 5 NOT NULL,
    claim_token uuid,
    claimed_at timestamp with time zone,
    lease_expires_at timestamp with time zone,
    claimed_fingerprint text,
    claimed_reference_fingerprint text,
    available_at timestamp with time zone DEFAULT now() NOT NULL,
    last_attempted_at timestamp with time zone,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT assurance_assessment_jobs_attempt_count_check CHECK ((attempt_count >= 0)),
    CONSTRAINT assurance_assessment_jobs_generation_check CHECK ((generation >= 1)),
    CONSTRAINT assurance_assessment_jobs_max_attempts_check CHECK (((max_attempts >= 1) AND (max_attempts <= 20))),
    CONSTRAINT assurance_assessment_jobs_published_generation_check CHECK (((published_generation IS NULL) OR (published_generation >= 1))),
    CONSTRAINT assurance_assessment_jobs_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'processing'::text, 'succeeded'::text, 'failed'::text])))
);

--
-- Name: assurance_assessment_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assurance_assessment_snapshots (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    cutoff date NOT NULL,
    generation bigint NOT NULL,
    status text NOT NULL,
    job_id uuid,
    attempt_id uuid NOT NULL,
    fingerprint text NOT NULL,
    reference_fingerprint text,
    source_versions jsonb DEFAULT '[]'::jsonb NOT NULL,
    evidence_gaps jsonb DEFAULT '[]'::jsonb NOT NULL,
    coverage jsonb DEFAULT '{}'::jsonb NOT NULL,
    findings jsonb DEFAULT '[]'::jsonb NOT NULL,
    actions jsonb DEFAULT '[]'::jsonb NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    published_at timestamp with time zone DEFAULT now() NOT NULL,
    superseded_at timestamp with time zone,
    superseded_by uuid,
    CONSTRAINT assurance_assessment_snapshots_generation_check CHECK ((generation >= 1)),
    CONSTRAINT assurance_assessment_snapshots_status_check CHECK ((status = ANY (ARRAY['partial'::text, 'complete'::text, 'failed'::text, 'stale'::text])))
);

--
-- Name: assurance_findings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assurance_findings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    review_id uuid NOT NULL,
    domain text NOT NULL,
    condition text NOT NULL,
    severity text NOT NULL,
    headline text NOT NULL,
    explanation text NOT NULL,
    baseline_value jsonb,
    current_value jsonb,
    variance jsonb,
    required_evidence text[] DEFAULT '{}'::text[] NOT NULL,
    baseline_document_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    current_document_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    source_excerpts jsonb DEFAULT '[]'::jsonb NOT NULL,
    confidence numeric(5,4),
    provenance jsonb DEFAULT '{}'::jsonb NOT NULL,
    confirmation_state text DEFAULT 'ai_extracted'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    correction jsonb,
    correction_reason text,
    corrected_by uuid,
    corrected_at timestamp with time zone,
    CONSTRAINT assurance_findings_condition_check CHECK ((condition = ANY (ARRAY['on_track'::text, 'needs_attention'::text, 'critical'::text, 'more_evidence_required'::text]))),
    CONSTRAINT assurance_findings_confidence_check CHECK (((confidence >= (0)::numeric) AND (confidence <= (1)::numeric))),
    CONSTRAINT assurance_findings_confirmation_state_check CHECK ((confirmation_state = ANY (ARRAY['ai_extracted'::text, 'user_confirmed'::text, 'user_edited'::text]))),
    CONSTRAINT assurance_findings_correction_attribution_check CHECK ((((correction IS NULL) AND (correction_reason IS NULL) AND (corrected_by IS NULL) AND (corrected_at IS NULL)) OR ((correction IS NOT NULL) AND (correction_reason IS NOT NULL) AND (corrected_by IS NOT NULL) AND (corrected_at IS NOT NULL)))),
    CONSTRAINT assurance_findings_domain_check CHECK ((domain = ANY (ARRAY['budget'::text, 'schedule'::text, 'risk'::text]))),
    CONSTRAINT assurance_findings_severity_check CHECK ((severity = ANY (ARRAY['information'::text, 'medium'::text, 'high'::text, 'critical'::text])))
);

--
-- Name: assurance_observation_coverage; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assurance_observation_coverage (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    document_id uuid NOT NULL,
    source_content_hash text NOT NULL,
    parser_version text NOT NULL,
    contract_version text NOT NULL,
    domain text NOT NULL,
    state text NOT NULL,
    total_groups integer NOT NULL,
    processed_groups integer NOT NULL,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT assurance_observation_coverage_check CHECK (((processed_groups >= 0) AND (processed_groups <= total_groups))),
    CONSTRAINT assurance_observation_coverage_contract_version_check CHECK (((length(contract_version) >= 1) AND (length(contract_version) <= 100))),
    CONSTRAINT assurance_observation_coverage_domain_check CHECK ((domain = ANY (ARRAY['budget'::text, 'schedule'::text, 'progress'::text, 'risk'::text]))),
    CONSTRAINT assurance_observation_coverage_parser_version_check CHECK (((length(parser_version) >= 1) AND (length(parser_version) <= 100))),
    CONSTRAINT assurance_observation_coverage_reason_check CHECK (((reason IS NULL) OR (length(reason) <= 1500))),
    CONSTRAINT assurance_observation_coverage_source_content_hash_check CHECK ((source_content_hash ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT assurance_observation_coverage_state_check CHECK ((state = ANY (ARRAY['processed'::text, 'unprocessed'::text, 'ambiguous_conflicting'::text, 'absent'::text]))),
    CONSTRAINT assurance_observation_coverage_total_groups_check CHECK ((total_groups >= 0))
);

--
-- Name: assurance_observation_decisions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assurance_observation_decisions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    target_type text DEFAULT 'assurance'::text NOT NULL,
    document_id uuid NOT NULL,
    source_content_hash text NOT NULL,
    parser_version text NOT NULL,
    contract_version text NOT NULL,
    observation_fingerprint text NOT NULL,
    decision text NOT NULL,
    corrected_observation jsonb,
    reason text NOT NULL,
    decided_by uuid NOT NULL,
    decided_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT assurance_observation_decisions_contract_version_check CHECK (((length(contract_version) >= 1) AND (length(contract_version) <= 100))),
    CONSTRAINT assurance_observation_decisions_corrected_observation_check CHECK (((corrected_observation IS NULL) OR (jsonb_typeof(corrected_observation) = 'object'::text))),
    CONSTRAINT assurance_observation_decisions_decision_check CHECK ((decision = ANY (ARRAY['accepted'::text, 'corrected'::text, 'rejected'::text]))),
    CONSTRAINT assurance_observation_decisions_observation_fingerprint_check CHECK ((observation_fingerprint ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT assurance_observation_decisions_parser_version_check CHECK (((length(parser_version) >= 1) AND (length(parser_version) <= 100))),
    CONSTRAINT assurance_observation_decisions_reason_check CHECK (((length(btrim(reason)) >= 1) AND (length(btrim(reason)) <= 1000))),
    CONSTRAINT assurance_observation_decisions_source_content_hash_check CHECK ((source_content_hash ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT assurance_observation_decisions_target_type_check CHECK ((target_type = ANY (ARRAY['assurance'::text, 'cost'::text])))
);

--
-- Name: assurance_observations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assurance_observations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    document_id uuid NOT NULL,
    source_content_hash text NOT NULL,
    parser_version text NOT NULL,
    contract_version text NOT NULL,
    domain text NOT NULL,
    observation_type text NOT NULL,
    observation jsonb NOT NULL,
    evidence_chunk_index integer NOT NULL,
    excerpt text NOT NULL,
    page_number integer,
    section_label text,
    source_location jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    observation_fingerprint text GENERATED ALWAYS AS (public.assurance_observation_fingerprint(observation, evidence_chunk_index, excerpt, source_location)) STORED,
    CONSTRAINT assurance_observations_check CHECK ((((domain = 'schedule'::text) AND (observation_type = 'milestone'::text)) OR ((domain = 'progress'::text) AND (observation_type = 'progress'::text)) OR ((domain = 'risk'::text) AND (observation_type = ANY (ARRAY['risk_snapshot'::text, 'risk_register_statement'::text]))))),
    CONSTRAINT assurance_observations_contract_version_check CHECK (((length(contract_version) >= 1) AND (length(contract_version) <= 100))),
    CONSTRAINT assurance_observations_domain_check CHECK ((domain = ANY (ARRAY['schedule'::text, 'progress'::text, 'risk'::text]))),
    CONSTRAINT assurance_observations_evidence_chunk_index_check CHECK ((evidence_chunk_index >= 0)),
    CONSTRAINT assurance_observations_excerpt_check CHECK (((length(excerpt) >= 1) AND (length(excerpt) <= 5000))),
    CONSTRAINT assurance_observations_observation_check CHECK ((jsonb_typeof(observation) = 'object'::text)),
    CONSTRAINT assurance_observations_observation_type_check CHECK ((observation_type = ANY (ARRAY['milestone'::text, 'progress'::text, 'risk_snapshot'::text, 'risk_register_statement'::text]))),
    CONSTRAINT assurance_observations_page_number_check CHECK (((page_number IS NULL) OR (page_number >= 1))),
    CONSTRAINT assurance_observations_parser_version_check CHECK (((length(parser_version) >= 1) AND (length(parser_version) <= 100))),
    CONSTRAINT assurance_observations_source_content_hash_check CHECK ((source_content_hash ~ '^[0-9a-f]{64}$'::text))
);

--
-- Name: assurance_progress_decisions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assurance_progress_decisions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    review_id uuid NOT NULL,
    group_key text NOT NULL,
    period_key text NOT NULL,
    role text NOT NULL,
    candidate_fingerprint text NOT NULL,
    selected_source_key text NOT NULL,
    selected_observation_id uuid NOT NULL,
    selected_document_id uuid NOT NULL,
    source_content_hash text NOT NULL,
    parser_version text NOT NULL,
    contract_version text NOT NULL,
    evidence_chunk_index integer NOT NULL,
    reason text NOT NULL,
    decided_by uuid NOT NULL,
    decided_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT assurance_progress_decisions_candidate_fingerprint_check CHECK ((candidate_fingerprint ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT assurance_progress_decisions_evidence_chunk_index_check CHECK ((evidence_chunk_index >= 0)),
    CONSTRAINT assurance_progress_decisions_group_key_check CHECK ((group_key ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT assurance_progress_decisions_period_key_check CHECK ((period_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'::text)),
    CONSTRAINT assurance_progress_decisions_reason_check CHECK (((length(btrim(reason)) >= 1) AND (length(btrim(reason)) <= 1000))),
    CONSTRAINT assurance_progress_decisions_role_check CHECK ((role = ANY (ARRAY['baseline'::text, 'current'::text]))),
    CONSTRAINT assurance_progress_decisions_selected_source_key_check CHECK ((selected_source_key ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT assurance_progress_decisions_source_content_hash_check CHECK ((source_content_hash ~ '^[0-9a-f]{64}$'::text))
);

--
-- Name: assurance_review_documents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assurance_review_documents (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    review_id uuid NOT NULL,
    document_id uuid NOT NULL,
    evidence_role text NOT NULL,
    added_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT assurance_review_documents_evidence_role_check CHECK ((evidence_role = ANY (ARRAY['baseline'::text, 'current'::text])))
);

--
-- Name: audit_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    actor_id uuid,
    event_type text NOT NULL,
    entity_type text NOT NULL,
    entity_id uuid NOT NULL,
    before_state jsonb,
    after_state jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: cost_baselines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cost_baselines (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    scope_level text NOT NULL,
    scope_label text,
    amount numeric NOT NULL,
    currency text NOT NULL,
    effective_date date NOT NULL,
    state text DEFAULT 'accepted'::text NOT NULL,
    observation_id uuid,
    source_document_id uuid,
    approved_by uuid NOT NULL,
    approval_note text,
    approved_at timestamp with time zone DEFAULT now() NOT NULL,
    superseded_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    superseded_by uuid,
    CONSTRAINT cost_baselines_approval_note_check CHECK (((approval_note IS NULL) OR (length(approval_note) <= 1000))),
    CONSTRAINT cost_baselines_check CHECK ((((state = 'accepted'::text) AND (superseded_at IS NULL)) OR ((state = 'superseded'::text) AND (superseded_at IS NOT NULL)))),
    CONSTRAINT cost_baselines_currency_check CHECK ((currency ~ '^[A-Z]{3}$'::text)),
    CONSTRAINT cost_baselines_scope_label_check CHECK (((scope_label IS NULL) OR (length(scope_label) <= 500))),
    CONSTRAINT cost_baselines_scope_level_check CHECK ((scope_level = ANY (ARRAY['project'::text, 'wbs'::text]))),
    CONSTRAINT cost_baselines_state_check CHECK ((state = ANY (ARRAY['accepted'::text, 'superseded'::text]))),
    CONSTRAINT cost_baselines_superseded_by_state_check CHECK (((state = 'superseded'::text) OR (superseded_by IS NULL)))
);

--
-- Name: cost_observations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cost_observations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    document_id uuid NOT NULL,
    measure text NOT NULL,
    source_value text NOT NULL,
    normalized_amount numeric,
    currency text,
    scope_level text NOT NULL,
    scope_label text,
    period_label text,
    as_of_date date,
    status_label text,
    evidence_chunk_index integer NOT NULL,
    excerpt text NOT NULL,
    page_number integer,
    section_label text,
    source_location jsonb,
    provider text,
    model text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    wbs_code text,
    wbs_parent_code text,
    wbs_name text,
    scope_description text,
    source_content_hash text,
    parser_version text,
    contract_version text,
    scope_source_id text,
    scope_provenance jsonb,
    observation_fingerprint text GENERATED ALWAYS AS (public.assurance_cost_observation_fingerprint(measure, source_value, normalized_amount, currency, scope_level, scope_label, evidence_chunk_index, excerpt, source_location)) STORED,
    CONSTRAINT cost_observations_contract_version_check CHECK (((contract_version IS NULL) OR ((length(contract_version) >= 1) AND (length(contract_version) <= 100)))),
    CONSTRAINT cost_observations_currency_check CHECK (((currency IS NULL) OR (currency ~ '^[A-Z]{3}$'::text))),
    CONSTRAINT cost_observations_evidence_chunk_index_check CHECK ((evidence_chunk_index >= 0)),
    CONSTRAINT cost_observations_excerpt_check CHECK (((length(excerpt) >= 1) AND (length(excerpt) <= 5000))),
    CONSTRAINT cost_observations_measure_check CHECK ((measure = ANY (ARRAY['approved_baseline'::text, 'actual_to_date'::text, 'committed'::text, 'eac'::text]))),
    CONSTRAINT cost_observations_page_number_check CHECK (((page_number IS NULL) OR (page_number >= 1))),
    CONSTRAINT cost_observations_parser_version_check CHECK (((parser_version IS NULL) OR ((length(parser_version) >= 1) AND (length(parser_version) <= 100)))),
    CONSTRAINT cost_observations_period_label_check CHECK (((period_label IS NULL) OR (length(period_label) <= 200))),
    CONSTRAINT cost_observations_project_scope_has_no_wbs_identity CHECK (((scope_level <> 'project'::text) OR ((wbs_code IS NULL) AND (wbs_parent_code IS NULL) AND (wbs_name IS NULL) AND (scope_description IS NULL)))),
    CONSTRAINT cost_observations_scope_description_check CHECK (((scope_description IS NULL) OR ((length(scope_description) >= 1) AND (length(scope_description) <= 2000)))),
    CONSTRAINT cost_observations_scope_label_check CHECK (((scope_label IS NULL) OR (length(scope_label) <= 500))),
    CONSTRAINT cost_observations_scope_level_check CHECK ((scope_level = ANY (ARRAY['project'::text, 'wbs'::text]))),
    CONSTRAINT cost_observations_scope_provenance_check CHECK (((scope_provenance IS NULL) OR (jsonb_typeof(scope_provenance) = 'array'::text))),
    CONSTRAINT cost_observations_scope_source_id_check CHECK (((scope_source_id IS NULL) OR ((length(scope_source_id) >= 1) AND (length(scope_source_id) <= 200)))),
    CONSTRAINT cost_observations_source_hash_check CHECK (((source_content_hash IS NULL) OR (source_content_hash ~ '^[0-9a-f]{64}$'::text))),
    CONSTRAINT cost_observations_source_value_check CHECK (((length(source_value) >= 1) AND (length(source_value) <= 5000))),
    CONSTRAINT cost_observations_status_label_check CHECK (((status_label IS NULL) OR (length(status_label) <= 200))),
    CONSTRAINT cost_observations_wbs_code_check CHECK (((wbs_code IS NULL) OR ((length(wbs_code) >= 1) AND (length(wbs_code) <= 200)))),
    CONSTRAINT cost_observations_wbs_name_check CHECK (((wbs_name IS NULL) OR ((length(wbs_name) >= 1) AND (length(wbs_name) <= 500)))),
    CONSTRAINT cost_observations_wbs_parent_code_check CHECK (((wbs_parent_code IS NULL) OR ((length(wbs_parent_code) >= 1) AND (length(wbs_parent_code) <= 200))))
);

--
-- Name: dashboard_critical_alerts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dashboard_critical_alerts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    severity public.alert_severity NOT NULL,
    impacted_area text NOT NULL,
    explanation text NOT NULL,
    evidence_count integer DEFAULT 0 NOT NULL,
    recommended_action text NOT NULL,
    source_path text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    ai_job_id uuid,
    CONSTRAINT dashboard_critical_alerts_evidence_count_check CHECK ((evidence_count >= 0))
);

--
-- Name: dashboard_health_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dashboard_health_snapshots (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    dimension public.health_dimension NOT NULL,
    score numeric(5,2),
    status public.health_status NOT NULL,
    evidence_coverage numeric(5,4),
    status_text text NOT NULL,
    snapshot_date date DEFAULT CURRENT_DATE NOT NULL,
    source_summary text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT dashboard_health_snapshots_evidence_coverage_check CHECK (((evidence_coverage >= (0)::numeric) AND (evidence_coverage <= (1)::numeric))),
    CONSTRAINT dashboard_health_snapshots_score_check CHECK (((score >= (0)::numeric) AND (score <= (100)::numeric)))
);

--
-- Name: document_chunks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.document_chunks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    document_id uuid NOT NULL,
    chunk_index integer NOT NULL,
    chunk_text text NOT NULL,
    page_number integer,
    section_label text,
    parser_metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    search_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, COALESCE(chunk_text, ''::text))) STORED,
    CONSTRAINT document_chunks_chunk_index_check CHECK ((chunk_index >= 0))
);

--
-- Name: document_extraction_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.document_extraction_groups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    document_id uuid NOT NULL,
    group_key text NOT NULL,
    content_hash text NOT NULL,
    parser_version text NOT NULL,
    schema_version text NOT NULL,
    group_index integer NOT NULL,
    chunk_start_index integer NOT NULL,
    chunk_end_index integer NOT NULL,
    status text NOT NULL,
    result jsonb,
    attempt_count integer DEFAULT 0 NOT NULL,
    provider text,
    model text,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT document_extraction_groups_attempt_count_check CHECK ((attempt_count >= 0)),
    CONSTRAINT document_extraction_groups_check CHECK ((chunk_end_index >= chunk_start_index)),
    CONSTRAINT document_extraction_groups_check1 CHECK ((((status = 'completed'::text) AND (result IS NOT NULL) AND (jsonb_typeof(result) = 'object'::text) AND (last_error IS NULL)) OR ((status = 'failed'::text) AND (result IS NULL) AND (last_error IS NOT NULL)))),
    CONSTRAINT document_extraction_groups_chunk_start_index_check CHECK ((chunk_start_index >= 0)),
    CONSTRAINT document_extraction_groups_content_hash_check CHECK ((content_hash ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT document_extraction_groups_group_index_check CHECK ((group_index >= 0)),
    CONSTRAINT document_extraction_groups_group_key_check CHECK ((group_key ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT document_extraction_groups_last_error_check CHECK (((last_error IS NULL) OR (length(last_error) <= 1000))),
    CONSTRAINT document_extraction_groups_status_check CHECK ((status = ANY (ARRAY['completed'::text, 'failed'::text])))
);

--
-- Name: document_summaries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.document_summaries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    summary_text text NOT NULL,
    confidence numeric(5,4) NOT NULL,
    quality_warning text,
    selected_document_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT document_summaries_confidence_check CHECK (((confidence >= (0)::numeric) AND (confidence <= (1)::numeric)))
);

--
-- Name: document_summary_sources; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.document_summary_sources (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    summary_id uuid NOT NULL,
    document_id uuid NOT NULL,
    document_chunk_id uuid,
    excerpt text,
    confidence numeric(5,4),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT document_summary_sources_confidence_check CHECK (((confidence >= (0)::numeric) AND (confidence <= (1)::numeric)))
);

--
-- Name: document_upload_submissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.document_upload_submissions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    archive_name text,
    archive_storage_path text,
    archive_manifest jsonb,
    batch_id uuid DEFAULT gen_random_uuid() NOT NULL
);

--
-- Name: documents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.documents (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    uploader_id uuid NOT NULL,
    document_type public.document_type NOT NULL,
    title text NOT NULL,
    file_name text NOT NULL,
    file_size bigint NOT NULL,
    mime_type text NOT NULL,
    storage_bucket text DEFAULT 'project-evidence'::text NOT NULL,
    storage_path text NOT NULL,
    processing_status public.document_processing_status DEFAULT 'uploaded'::public.document_processing_status NOT NULL,
    processing_error text,
    document_date date,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    evidence_role text,
    classification_confidence numeric(5,4),
    classification_reason text,
    detected_reporting_period date,
    document_type_hint public.document_type,
    document_date_hint date,
    reporting_period_hint date,
    workstream_hint text,
    suggested_document_type public.document_type,
    confirmed_document_type public.document_type,
    suggested_document_date date,
    suggested_workstream text,
    suggested_evidence_role text,
    confirmed_evidence_role text,
    workstream text,
    confirmed_document_date date,
    confirmed_reporting_period date,
    confirmed_workstream text,
    confirmed_by uuid,
    confirmed_at timestamp with time zone,
    submission_id uuid,
    archive_member_identity text,
    content_hash text,
    assurance_observation_parser_version text,
    assurance_observation_contract_version text,
    upload_attempt_id uuid,
    CONSTRAINT documents_classification_confidence_check CHECK (((classification_confidence IS NULL) OR ((classification_confidence >= (0)::numeric) AND (classification_confidence <= (1)::numeric)))),
    CONSTRAINT documents_confirmed_evidence_role_check CHECK ((confirmed_evidence_role = ANY (ARRAY['baseline'::text, 'current'::text, 'supporting'::text]))),
    CONSTRAINT documents_evidence_role_check CHECK ((evidence_role = ANY (ARRAY['baseline'::text, 'current'::text, 'supporting'::text]))),
    CONSTRAINT documents_file_size_check CHECK ((file_size > 0)),
    CONSTRAINT documents_mime_type_not_empty_check CHECK ((length(TRIM(BOTH FROM mime_type)) > 0)),
    CONSTRAINT documents_suggested_evidence_role_check CHECK ((suggested_evidence_role = ANY (ARRAY['baseline'::text, 'current'::text, 'supporting'::text])))
);

--
-- Name: evidence_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.evidence_links (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    extracted_fact_id uuid,
    document_id uuid NOT NULL,
    document_chunk_id uuid,
    excerpt text,
    confidence numeric(5,4),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT evidence_links_confidence_check CHECK (((confidence >= (0)::numeric) AND (confidence <= (1)::numeric)))
);

--
-- Name: extracted_facts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.extracted_facts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    extraction_run_id uuid,
    fact_type public.extracted_fact_type NOT NULL,
    extracted_text text NOT NULL,
    original_value text NOT NULL,
    edited_value text,
    confidence numeric(5,4) NOT NULL,
    confirmation_state public.fact_confirmation_state DEFAULT 'ai_extracted'::public.fact_confirmation_state NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    correction_reason text,
    corrected_by uuid,
    corrected_at timestamp with time zone,
    CONSTRAINT extracted_facts_confidence_check CHECK (((confidence >= (0)::numeric) AND (confidence <= (1)::numeric))),
    CONSTRAINT extracted_facts_correction_attribution_check CHECK ((((correction_reason IS NULL) AND (corrected_by IS NULL) AND (corrected_at IS NULL)) OR ((edited_value IS NOT NULL) AND (correction_reason IS NOT NULL) AND (btrim(correction_reason) <> ''::text) AND (corrected_at IS NOT NULL))))
);

--
-- Name: extraction_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.extraction_runs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    document_id uuid,
    ai_job_id uuid,
    status public.document_processing_status DEFAULT 'queued'::public.document_processing_status NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: milestone_mappings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.milestone_mappings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    source_label text NOT NULL,
    canonical_label text NOT NULL,
    state text DEFAULT 'accepted'::text NOT NULL,
    proposed_by_model boolean DEFAULT false NOT NULL,
    note text,
    created_by uuid,
    accepted_by uuid,
    accepted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    superseded_by uuid,
    superseded_at timestamp with time zone,
    CONSTRAINT milestone_mappings_canonical_label_check CHECK (((length(canonical_label) >= 1) AND (length(canonical_label) <= 500))),
    CONSTRAINT milestone_mappings_check CHECK ((source_label <> canonical_label)),
    CONSTRAINT milestone_mappings_decision_attribution_check CHECK ((((state = 'accepted'::text) AND (accepted_by IS NOT NULL) AND (accepted_at IS NOT NULL) AND (superseded_at IS NULL) AND (superseded_by IS NULL)) OR ((state = 'superseded'::text) AND (accepted_by IS NOT NULL) AND (accepted_at IS NOT NULL) AND (superseded_at IS NOT NULL)) OR ((state = ANY (ARRAY['proposed'::text, 'rejected'::text])) AND (accepted_by IS NULL) AND (accepted_at IS NULL) AND (superseded_by IS NULL) AND (superseded_at IS NULL)))),
    CONSTRAINT milestone_mappings_note_check CHECK (((note IS NULL) OR (length(note) <= 1000))),
    CONSTRAINT milestone_mappings_source_label_check CHECK (((length(source_label) >= 1) AND (length(source_label) <= 500))),
    CONSTRAINT milestone_mappings_state_check CHECK ((state = ANY (ARRAY['proposed'::text, 'accepted'::text, 'rejected'::text, 'superseded'::text])))
);

--
-- Name: organizations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.organizations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.profiles (
    id uuid NOT NULL,
    full_name text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: progress_rag_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.progress_rag_rules (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    rule_version text NOT NULL,
    thresholds jsonb NOT NULL,
    note text,
    state text DEFAULT 'active'::text NOT NULL,
    approved_by uuid NOT NULL,
    approved_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    superseded_at timestamp with time zone,
    CONSTRAINT progress_rag_rules_check CHECK (((state = 'active'::text) = (superseded_at IS NULL))),
    CONSTRAINT progress_rag_rules_note_check CHECK (((note IS NULL) OR (length(note) <= 1000))),
    CONSTRAINT progress_rag_rules_rule_version_check CHECK (((length(rule_version) >= 1) AND (length(rule_version) <= 100))),
    CONSTRAINT progress_rag_rules_state_check CHECK ((state = ANY (ARRAY['active'::text, 'superseded'::text]))),
    CONSTRAINT progress_rag_rules_thresholds_check CHECK (((jsonb_typeof(thresholds) = 'object'::text) AND (thresholds ?& ARRAY['amber_below_pp'::text, 'red_below_pp'::text]) AND (((thresholds - 'amber_below_pp'::text) - 'red_below_pp'::text) = '{}'::jsonb) AND
CASE
    WHEN ((jsonb_typeof((thresholds -> 'amber_below_pp'::text)) = 'number'::text) AND (jsonb_typeof((thresholds -> 'red_below_pp'::text)) = 'number'::text)) THEN (((((thresholds ->> 'red_below_pp'::text))::numeric >= ('-100'::integer)::numeric) AND (((thresholds ->> 'red_below_pp'::text))::numeric <= (100)::numeric)) AND ((((thresholds ->> 'amber_below_pp'::text))::numeric >= ('-100'::integer)::numeric) AND (((thresholds ->> 'amber_below_pp'::text))::numeric <= (100)::numeric)) AND (((thresholds ->> 'red_below_pp'::text))::numeric < ((thresholds ->> 'amber_below_pp'::text))::numeric))
    ELSE false
END))
);

--
-- Name: project_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_members (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    user_id uuid NOT NULL,
    role public.project_role NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: projects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.projects (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name text NOT NULL,
    health_status text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: recommended_actions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.recommended_actions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    source_alert_id uuid,
    title text NOT NULL,
    owner_name text,
    due_date date,
    priority public.action_priority DEFAULT 'medium'::public.action_priority NOT NULL,
    status public.action_status DEFAULT 'open'::public.action_status NOT NULL,
    source_path text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    source_anomaly_id uuid,
    ai_job_id uuid
);

--
-- Name: report_exports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.report_exports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    report_preview_id uuid NOT NULL,
    exported_by uuid NOT NULL,
    export_format public.report_export_format NOT NULL,
    storage_bucket text DEFAULT 'project-reports'::text NOT NULL,
    storage_path text NOT NULL,
    file_name text NOT NULL,
    file_size bigint DEFAULT 0 NOT NULL,
    status public.report_review_state DEFAULT 'exported'::public.report_review_state NOT NULL,
    error_message text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT report_exports_file_size_check CHECK ((file_size >= 0))
);

--
-- Name: report_previews; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.report_previews (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    created_by uuid NOT NULL,
    report_type public.report_type NOT NULL,
    reporting_period text NOT NULL,
    audience text NOT NULL,
    detail_level text NOT NULL,
    original_sections jsonb NOT NULL,
    edited_sections jsonb,
    included_evidence_counts jsonb DEFAULT '{}'::jsonb NOT NULL,
    provenance jsonb DEFAULT '[]'::jsonb NOT NULL,
    review_state public.report_review_state DEFAULT 'draft_ai_generated'::public.report_review_state NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    assurance_review_id uuid,
    snapshot_id text,
    snapshot_cutoff date,
    snapshot_version text,
    snapshot_manifest jsonb DEFAULT '{}'::jsonb NOT NULL
);

--
-- Name: risk_identity_mappings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.risk_identity_mappings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    source_label text NOT NULL,
    canonical_label text NOT NULL,
    state text DEFAULT 'accepted'::text NOT NULL,
    proposed_by_model boolean DEFAULT false NOT NULL,
    note text,
    created_by uuid,
    accepted_by uuid,
    accepted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    superseded_by uuid,
    superseded_at timestamp with time zone,
    CONSTRAINT risk_identity_mappings_canonical_label_check CHECK (((length(canonical_label) >= 1) AND (length(canonical_label) <= 500))),
    CONSTRAINT risk_identity_mappings_check CHECK ((source_label <> canonical_label)),
    CONSTRAINT risk_identity_mappings_decision_attribution_check CHECK ((((state = 'accepted'::text) AND (accepted_by IS NOT NULL) AND (accepted_at IS NOT NULL) AND (superseded_at IS NULL) AND (superseded_by IS NULL)) OR ((state = 'superseded'::text) AND (accepted_by IS NOT NULL) AND (accepted_at IS NOT NULL) AND (superseded_at IS NOT NULL)) OR ((state = ANY (ARRAY['proposed'::text, 'rejected'::text])) AND (accepted_by IS NULL) AND (accepted_at IS NULL) AND (superseded_by IS NULL) AND (superseded_at IS NULL)))),
    CONSTRAINT risk_identity_mappings_note_check CHECK (((note IS NULL) OR (length(note) <= 1000))),
    CONSTRAINT risk_identity_mappings_source_label_check CHECK (((length(source_label) >= 1) AND (length(source_label) <= 500))),
    CONSTRAINT risk_identity_mappings_state_check CHECK ((state = ANY (ARRAY['proposed'::text, 'accepted'::text, 'rejected'::text, 'superseded'::text])))
);

--
-- Name: risk_scale_mappings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.risk_scale_mappings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    source_label text NOT NULL,
    canonical_label text NOT NULL,
    state text DEFAULT 'accepted'::text NOT NULL,
    proposed_by_model boolean DEFAULT false NOT NULL,
    note text,
    created_by uuid,
    accepted_by uuid,
    accepted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    superseded_by uuid,
    superseded_at timestamp with time zone,
    CONSTRAINT risk_scale_mappings_canonical_label_check CHECK (((length(canonical_label) >= 1) AND (length(canonical_label) <= 500))),
    CONSTRAINT risk_scale_mappings_check CHECK ((source_label <> canonical_label)),
    CONSTRAINT risk_scale_mappings_decision_attribution_check CHECK ((((state = 'accepted'::text) AND (accepted_by IS NOT NULL) AND (accepted_at IS NOT NULL) AND (superseded_at IS NULL) AND (superseded_by IS NULL)) OR ((state = 'superseded'::text) AND (accepted_by IS NOT NULL) AND (accepted_at IS NOT NULL) AND (superseded_at IS NOT NULL)) OR ((state = ANY (ARRAY['proposed'::text, 'rejected'::text])) AND (accepted_by IS NULL) AND (accepted_at IS NULL) AND (superseded_by IS NULL) AND (superseded_at IS NULL)))),
    CONSTRAINT risk_scale_mappings_note_check CHECK (((note IS NULL) OR (length(note) <= 1000))),
    CONSTRAINT risk_scale_mappings_source_label_check CHECK (((length(source_label) >= 1) AND (length(source_label) <= 500))),
    CONSTRAINT risk_scale_mappings_state_check CHECK ((state = ANY (ARRAY['proposed'::text, 'accepted'::text, 'rejected'::text, 'superseded'::text])))
);

--
-- Name: wbs_mappings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.wbs_mappings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    source_label text NOT NULL,
    canonical_label text NOT NULL,
    state text DEFAULT 'accepted'::text NOT NULL,
    proposed_by_model boolean DEFAULT false NOT NULL,
    note text,
    created_by uuid,
    accepted_by uuid,
    accepted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    superseded_by uuid,
    superseded_at timestamp with time zone,
    CONSTRAINT wbs_mappings_canonical_label_check CHECK (((length(canonical_label) >= 1) AND (length(canonical_label) <= 500))),
    CONSTRAINT wbs_mappings_check CHECK ((source_label <> canonical_label)),
    CONSTRAINT wbs_mappings_decision_attribution_check CHECK ((((state = 'accepted'::text) AND (accepted_by IS NOT NULL) AND (accepted_at IS NOT NULL) AND (superseded_at IS NULL) AND (superseded_by IS NULL)) OR ((state = 'superseded'::text) AND (accepted_by IS NOT NULL) AND (accepted_at IS NOT NULL) AND (superseded_at IS NOT NULL)) OR ((state = ANY (ARRAY['proposed'::text, 'rejected'::text])) AND (accepted_by IS NULL) AND (accepted_at IS NULL) AND (superseded_by IS NULL) AND (superseded_at IS NULL)))),
    CONSTRAINT wbs_mappings_note_check CHECK (((note IS NULL) OR (length(note) <= 1000))),
    CONSTRAINT wbs_mappings_source_label_check CHECK (((length(source_label) >= 1) AND (length(source_label) <= 500))),
    CONSTRAINT wbs_mappings_state_check CHECK ((state = ANY (ARRAY['proposed'::text, 'accepted'::text, 'rejected'::text, 'superseded'::text])))
);



--
-- Name: EXTENSION pgcrypto; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION pgcrypto IS 'cryptographic functions';

--
-- Name: accept_cost_baseline(uuid, uuid, date, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.accept_cost_baseline(p_project_id uuid, p_observation_id uuid, p_effective_date date, p_note text DEFAULT NULL::text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  observation public.cost_observations;
  new_id uuid;
  active public.cost_baselines;
begin
  if public.current_app_user_id() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Your project role cannot approve a cost baseline.';
  end if;
  if p_effective_date is null or length(coalesce(p_note, '')) > 1000 then
    raise exception 'A valid effective date and note are required.';
  end if;
  perform 1 from public.projects where id = p_project_id for update;
  if not found then raise exception 'Project was not found.'; end if;
  select o.* into observation from public.cost_observations o
    join public.documents d on d.id = o.document_id and d.project_id = p_project_id
    where o.id = p_observation_id and o.project_id = p_project_id
      and d.processing_status in ('completed', 'needs_review')
      and o.source_content_hash = d.content_hash
      and o.parser_version = d.assurance_observation_parser_version
      and o.contract_version = d.assurance_observation_contract_version
    for share of o;
  if not found or observation.measure <> 'approved_baseline'
    or observation.normalized_amount is null or observation.currency is null then
    raise exception 'Only a current source-backed approved-baseline observation with a valid amount and currency can be accepted.';
  end if;
  select b.* into active from public.cost_baselines b
    where b.project_id = p_project_id and b.scope_level = observation.scope_level
      and b.scope_label is not distinct from observation.scope_label and b.state = 'accepted'
    for update;
  if found and active.observation_id = observation.id
    and active.source_document_id = observation.document_id
    and active.amount = observation.normalized_amount and active.currency = observation.currency
    and active.effective_date = p_effective_date
    and active.approval_note is not distinct from nullif(btrim(p_note), '') then
    return active.id;
  end if;
  update public.cost_baselines set state = 'superseded', superseded_at = clock_timestamp(),
    superseded_by = public.current_app_user_id()
    where project_id = p_project_id and scope_level = observation.scope_level
      and scope_label is not distinct from observation.scope_label and state = 'accepted';
  insert into public.cost_baselines(
    project_id, scope_level, scope_label, amount, currency, effective_date,
    observation_id, source_document_id, approved_by, approval_note
  ) values (
    p_project_id, observation.scope_level, observation.scope_label, observation.normalized_amount,
    observation.currency, p_effective_date, observation.id, observation.document_id, public.current_app_user_id(),
    nullif(btrim(p_note), '')
  ) returning id into new_id;
  perform public.invalidate_assurance_reference_results(p_project_id);
  return new_id;
end;
$$;

--
-- Name: approve_progress_rag_rule(uuid, text, jsonb, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.approve_progress_rag_rule(p_project_id uuid, p_rule_version text, p_thresholds jsonb, p_note text, p_approved_by uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform 1 from public.projects where id = p_project_id for update;
  if not found then raise exception 'Project was not found.'; end if;

  update public.progress_rag_rules
  set state = 'superseded', superseded_at = clock_timestamp()
  where project_id = p_project_id and state = 'active';

  insert into public.progress_rag_rules (project_id, rule_version, thresholds, note, approved_by)
  values (p_project_id, p_rule_version, p_thresholds, p_note, p_approved_by);
end;
$$;

--
-- Name: assert_document_job_owner(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assert_document_job_owner(owner_job_id uuid, owner_claim_token uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare job public.ai_jobs%rowtype;
begin
  if owner_claim_token is null then
    raise exception 'Ownership rejected: a claim token is required for every durable write.';
  end if;
  select * into job from public.ai_jobs where id = owner_job_id for update;
  if not found then raise exception 'Ownership rejected: document job was not found.'; end if;
  if job.claim_token is null or job.claim_token <> owner_claim_token then
    raise exception 'Ownership rejected: this attempt lost ownership of the job (stale claim token).';
  end if;
  if job.status <> 'processing' then
    raise exception 'Ownership rejected: job is %, not processing.', job.status;
  end if;
  if job.lease_expires_at is null or job.lease_expires_at < now() then
    raise exception 'Ownership rejected: the attempt lease has expired; ownership was revoked.';
  end if;
  perform 1 from public.projects where id = job.project_id for update;
  if not found then raise exception 'Ownership rejected: project was not found.'; end if;
end;
$$;

--
-- Name: assurance_analysis_is_current(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_analysis_is_current(p_project_id uuid, p_review_id uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare r public.assurance_reviews; s jsonb; refs jsonb; success jsonb; attempt jsonb;
begin
  select * into r from public.assurance_reviews where id = p_review_id and project_id = p_project_id;
  if not found then return false; end if;
  success := r.analysis_metadata->'last_success'; attempt := r.analysis_metadata->'latest_attempt';
  if success->>'id' is null or attempt->>'outcome' is distinct from 'succeeded'
    or attempt->>'id' is distinct from success->>'id'
    or r.status not in ('findings_ready', 'report_draft', 'approved') then return false; end if;
  begin
    s := public.assurance_source_snapshot(p_project_id, p_review_id);
    refs := public.assurance_reference_snapshot(p_project_id, p_review_id);
  exception when others then return false; end;
  if s->>'fingerprint' is distinct from success->>'fingerprint'
    or refs->>'fingerprint' is distinct from success->>'reference_fingerprint' then return false; end if;
  return (select count(*) = 3 and count(distinct domain) = 3 and bool_and(coalesce(
    provenance->>'analysis_attempt_id' = success->>'id'
    and to_jsonb(baseline_document_ids) = s->'baseline_ids'
    and to_jsonb(current_document_ids) = s->'current_ids', false))
    from public.assurance_findings where review_id = p_review_id and project_id = p_project_id);
end;
$$;

--
-- Name: assurance_assessment_decisions(uuid, uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_assessment_decisions(p_project_id uuid, p_document_ids uuid[]) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare decisions jsonb;
begin
  with matched as (
    select d.id, d.target_type, d.document_id, d.source_content_hash, d.parser_version,
      d.contract_version, d.observation_fingerprint, d.decision, d.corrected_observation,
      d.reason, d.decided_by, d.decided_at,
      (select coalesce(jsonb_agg(o.id order by o.id), '[]'::jsonb)
        from public.assurance_observations o
        where o.project_id = d.project_id and o.document_id = d.document_id
          and o.source_content_hash = d.source_content_hash
          and o.parser_version = d.parser_version
          and o.contract_version = d.contract_version
          and o.observation_fingerprint = d.observation_fingerprint) as observation_ids,
      (select coalesce(jsonb_agg(c.id order by c.id), '[]'::jsonb)
        from public.cost_observations c
        where c.project_id = d.project_id and c.document_id = d.document_id
          and c.source_content_hash = d.source_content_hash
          and c.parser_version = d.parser_version
          and c.contract_version = d.contract_version
          and c.observation_fingerprint = d.observation_fingerprint) as cost_observation_ids
    from public.assurance_observation_decisions d
    where d.project_id = p_project_id
      and d.document_id = any(coalesce(p_document_ids, '{}'::uuid[]))
      and exists (
        select 1 from public.documents doc
        where doc.id = d.document_id and doc.project_id = d.project_id
          and doc.content_hash = d.source_content_hash
          and doc.assurance_observation_parser_version = d.parser_version
          and doc.assurance_observation_contract_version = d.contract_version
      )
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id, 'target_type', m.target_type, 'document_id', m.document_id,
    'source_content_hash', m.source_content_hash, 'parser_version', m.parser_version,
    'contract_version', m.contract_version, 'observation_fingerprint', m.observation_fingerprint,
    'decision', m.decision, 'corrected_observation', m.corrected_observation,
    'reason', m.reason, 'decided_by', m.decided_by, 'decided_at', m.decided_at,
    'observation_ids', m.observation_ids, 'cost_observation_ids', m.cost_observation_ids
  ) order by m.document_id, m.target_type, m.observation_fingerprint, m.id), '[]'::jsonb)
  into decisions
  from matched m
  where jsonb_array_length(m.observation_ids) > 0
     or jsonb_array_length(m.cost_observation_ids) > 0;
  return decisions;
end;
$$;

--
-- Name: assurance_assessment_evidence(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_assessment_evidence(p_project_id uuid, p_cutoff date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  sources jsonb;
  gaps jsonb;
begin
  if p_project_id is null or p_cutoff is null then
    raise exception 'A project and an explicit cut-off are required for automatic assessment.';
  end if;
  if not exists (select 1 from public.projects where id = p_project_id) then
    raise exception 'Project was not found.';
  end if;

  -- Documents whose role and reporting period a reviewer confirmed, whose
  -- current source version still holds published observations, and whose period
  -- is the newest confirmed period at or before this cut-off for its role.
  with newest as (
  select d.id as document_id, d.confirmed_evidence_role as role, d.confirmed_reporting_period as period
  from public.documents d
  join (
    select d2.confirmed_evidence_role as role, max(d2.confirmed_reporting_period) as period
    from public.documents d2
    where d2.project_id = p_project_id
      and d2.confirmed_evidence_role in ('baseline', 'current')
      and d2.confirmed_reporting_period is not null
      and d2.confirmed_reporting_period <= p_cutoff
      and d2.processing_status in ('completed', 'needs_review')
      and d2.content_hash is not null
      and d2.assurance_observation_parser_version is not null
      and d2.assurance_observation_contract_version is not null
      and (
        d2.processing_status = 'completed'
        -- A needs_review document contributes only when its current version has
        -- validated coverage; that is the same rule the manual evidence picker
        -- applies. A needs_review document without coverage is not evidence yet.
        or exists (
          select 1 from public.assurance_observation_coverage c
          where c.project_id = d2.project_id and c.document_id = d2.id
            and c.source_content_hash = d2.content_hash
            and c.parser_version = d2.assurance_observation_parser_version
            and c.contract_version = d2.assurance_observation_contract_version
        )
      )
      and (
        exists (
          select 1 from public.assurance_observations o
          where o.project_id = d2.project_id and o.document_id = d2.id
            and o.source_content_hash = d2.content_hash
            and o.parser_version = d2.assurance_observation_parser_version
            and o.contract_version = d2.assurance_observation_contract_version
        )
        or exists (
          select 1 from public.cost_observations o
          where o.project_id = d2.project_id and o.document_id = d2.id
            and o.source_content_hash = d2.content_hash
            and o.parser_version = d2.assurance_observation_parser_version
            and o.contract_version = d2.assurance_observation_contract_version
        )
      )
    group by d2.confirmed_evidence_role
  ) newest on newest.role = d.confirmed_evidence_role
    and newest.period = d.confirmed_reporting_period
  where d.project_id = p_project_id
    and d.processing_status in ('completed', 'needs_review')
  )

  select coalesce(jsonb_agg(jsonb_build_object(
    'document_id', d.id,
    'role', c.role,
    'period', c.period,
    'processing_status', d.processing_status,
    'title', d.title,
    -- source_version is the exact published version this snapshot reads; a
    -- version change invalidates the snapshot instead of silently mixing rows.
    'source_version', jsonb_build_object(
      'content_hash', d.content_hash,
      'parser_version', d.assurance_observation_parser_version,
      'contract_version', d.assurance_observation_contract_version
    ),
    'source', jsonb_build_object(
      'title', d.title, 'file_name', d.file_name,
      'document_date', d.document_date,
      'confirmed_document_date', d.confirmed_document_date,
      'confirmed_document_type', d.confirmed_document_type,
      'confirmed_evidence_role', d.confirmed_evidence_role,
      'confirmed_reporting_period', d.confirmed_reporting_period,
      'confirmed_workstream', d.confirmed_workstream
    ),
    'cost_observations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id, 'project_id', o.project_id, 'document_id', o.document_id,
        'source_content_hash', o.source_content_hash, 'parser_version', o.parser_version,
        'contract_version', o.contract_version, 'measure', o.measure, 'source_value', o.source_value,
        'normalized_amount', o.normalized_amount, 'currency', o.currency,
        'scope_level', o.scope_level, 'scope_label', o.scope_label,
        'scope_source_id', o.scope_source_id, 'scope_provenance', o.scope_provenance,
        'wbs_code', o.wbs_code, 'wbs_parent_code', o.wbs_parent_code,
        'wbs_name', o.wbs_name, 'scope_description', o.scope_description,
        'period_label', o.period_label, 'as_of_date', o.as_of_date,
        'status_label', o.status_label, 'evidence_chunk_index', o.evidence_chunk_index,
        'excerpt', o.excerpt, 'page_number', o.page_number, 'section_label', o.section_label,
        'source_location', o.source_location, 'observation_fingerprint', o.observation_fingerprint,
        'evidence_role', c.role
      ) order by o.measure, o.scope_label nulls first, o.evidence_chunk_index, o.id)
      from public.cost_observations o
      where o.project_id = p_project_id and o.document_id = d.id
        and o.source_content_hash = d.content_hash
        and o.parser_version = d.assurance_observation_parser_version
        and o.contract_version = d.assurance_observation_contract_version
    ), '[]'::jsonb),
    'assurance_observations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id, 'domain', o.domain, 'observation_type', o.observation_type,
        'observation', o.observation, 'evidence_chunk_index', o.evidence_chunk_index,
        'excerpt', o.excerpt, 'page_number', o.page_number,
        'section_label', o.section_label, 'source_location', o.source_location
      ) order by o.domain, o.observation_type, o.evidence_chunk_index, o.id)
      from public.assurance_observations o
      where o.project_id = p_project_id and o.document_id = d.id
        and o.source_content_hash = d.content_hash
        and o.parser_version = d.assurance_observation_parser_version
        and o.contract_version = d.assurance_observation_contract_version
    ), '[]'::jsonb),
    'assurance_observation_coverage', (
      select jsonb_agg(jsonb_build_object(
        'domain', domains.domain,
        'state', coalesce(cv.state, 'unprocessed'),
        'total_groups', coalesce(cv.total_groups, 0),
        'processed_groups', coalesce(cv.processed_groups, 0),
        'reason', coalesce(cv.reason,
          'No validated observation coverage exists for this source version; re-run extraction.')
      ) order by domains.domain)
      from unnest(array['budget', 'schedule', 'progress', 'risk']::text[]) domains(domain)
      left join public.assurance_observation_coverage cv
        on cv.project_id = p_project_id and cv.document_id = d.id
        and cv.source_content_hash = d.content_hash
        and cv.parser_version = d.assurance_observation_parser_version
        and cv.contract_version = d.assurance_observation_contract_version
        and cv.domain = domains.domain
    )
  ) order by c.role, d.id), '[]'::jsonb)
  into sources
  from newest c
  join public.documents d on d.id = c.document_id and d.project_id = p_project_id;

  -- Why otherwise published evidence is not part of this cut-off. These are
  -- published with the snapshot so a gap is never mistaken for a zero or a
  -- clean result. A document that has not published observations yet is not
  -- evidence and not a gap here; its own processing status shows that.
  with selected as (
    select (value->>'document_id')::uuid as document_id, value->>'role' as role
    from jsonb_array_elements(coalesce(sources, '[]'::jsonb)) as selected_source(value)
  ),
  published_rejections as (
    select jsonb_build_object(
      'document_id', d.id, 'title', d.title,
      'role', d.confirmed_evidence_role, 'reason', reason.text, 'detail', reason.detail
    ) as gap
    from public.documents d
    cross join lateral (
      select 'reporting_period_not_confirmed' as text,
        'No reviewer-confirmed reporting period; the document cannot be placed at a cut-off.' as detail
      where d.confirmed_reporting_period is null
      union all
      select 'evidence_role_not_confirmed',
        'No reviewer-confirmed baseline/current role; confirm the role or select it in a manual review.'
      where d.confirmed_reporting_period is not null and d.confirmed_evidence_role is null
      union all
      select 'evidence_role_supporting',
        'Confirmed as supporting evidence; supporting documents are never a comparison baseline or current source.'
      where d.confirmed_evidence_role = 'supporting'
      union all
      select 'requires_review_without_current_coverage',
        'A needs_review document contributes only with validated coverage for its current source version.'
      where d.processing_status = 'needs_review'
        and not exists (
          select 1 from public.assurance_observation_coverage c
          where c.project_id = d.project_id and c.document_id = d.id
            and c.source_content_hash = d.content_hash
            and c.parser_version = d.assurance_observation_parser_version
            and c.contract_version = d.assurance_observation_contract_version
        )
      union all
      select 'superseded_by_newer_confirmed_period',
        'A newer confirmed reporting period exists for this role at or before the cut-off.'
      where d.confirmed_reporting_period is not null
        and d.confirmed_reporting_period <= p_cutoff
        and d.confirmed_evidence_role in ('baseline', 'current')
        and not exists (select 1 from selected c where c.document_id = d.id)
        and exists (select 1 from selected c where c.role = d.confirmed_evidence_role)
    ) reason
    where d.project_id = p_project_id
      and d.processing_status in ('completed', 'needs_review')
      and d.content_hash is not null
      and d.assurance_observation_parser_version is not null
      and d.assurance_observation_contract_version is not null
      and (
        exists (
          select 1 from public.assurance_observations o
          where o.project_id = d.project_id and o.document_id = d.id
            and o.source_content_hash = d.content_hash
            and o.parser_version = d.assurance_observation_parser_version
            and o.contract_version = d.assurance_observation_contract_version
        )
        or exists (
          select 1 from public.cost_observations o
          where o.project_id = d.project_id and o.document_id = d.id
            and o.source_content_hash = d.content_hash
            and o.parser_version = d.assurance_observation_parser_version
            and o.contract_version = d.assurance_observation_contract_version
        )
      )
  ),
  role_gaps as (
    select jsonb_build_object(
      'document_id', null, 'title', null, 'role', missing.role,
      'reason', missing.role || '_evidence_not_confirmed',
      'detail', 'No document with a reviewer-confirmed ' || missing.role
        || ' role and a reporting period at or before this cut-off is available.'
    ) as gap
    from unnest(array['baseline', 'current']::text[]) missing(role)
    where not exists (select 1 from selected c where c.role = missing.role)
  )
  select coalesce(jsonb_agg(gap order by gap->>'reason', gap->>'document_id'), '[]'::jsonb)
  into gaps
  from (
    select gap from published_rejections where gap->>'reason' is not null
    union all
    select gap from role_gaps
  ) gap_rows;

  return jsonb_build_object(
    'project_id', p_project_id,
    'cutoff', p_cutoff,
    'sources', coalesce(sources, '[]'::jsonb),
    'gaps', gaps,
    'fingerprint', encode(sha256(convert_to(coalesce(sources, '[]'::jsonb)::text, 'UTF8')), 'hex')
  );
end;
$$;

--
-- Name: assurance_assessment_prior_risk(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_assessment_prior_risk(p_project_id uuid, p_cutoff date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  previous public.assurance_assessment_snapshots%rowtype;
  evidence jsonb;
  sources jsonb;
  decisions jsonb;
  gap text;
  prior jsonb;
  document_ids uuid[];
begin
  select * into previous
  from public.assurance_assessment_snapshots s
  where s.project_id = p_project_id and s.superseded_at is null
    and s.cutoff < p_cutoff and s.status in ('partial', 'complete')
  order by s.cutoff desc
  limit 1;

  if not found then
    prior := jsonb_build_object(
      'current_cutoff', p_cutoff, 'review', null, 'sources', '[]'::jsonb,
      'observation_decisions', '[]'::jsonb, 'gap_reason', 'no_prior_assessment_snapshot');
    return prior || jsonb_build_object(
      'fingerprint', encode(sha256(convert_to(prior::text, 'UTF8')), 'hex'));
  end if;

  evidence := public.assurance_assessment_evidence(p_project_id, previous.cutoff);
  if evidence->>'fingerprint' is distinct from previous.fingerprint then
    prior := jsonb_build_object(
      'current_cutoff', p_cutoff, 'review', null, 'sources', '[]'::jsonb,
      'observation_decisions', '[]'::jsonb, 'gap_reason', 'prior_snapshot_evidence_changed');
    return prior || jsonb_build_object(
      'fingerprint', encode(sha256(convert_to(prior::text, 'UTF8')), 'hex'));
  end if;

  select coalesce(jsonb_agg(value order by value->>'document_id'), '[]'::jsonb)
  into sources
  from jsonb_array_elements(evidence->'sources') as prior_source(value)
  where value->>'role' = 'current';

  select coalesce(array_agg(distinct (value->>'document_id')::uuid), '{}'::uuid[])
  into document_ids from jsonb_array_elements(sources) as prior_source(value);
  decisions := public.assurance_assessment_decisions(p_project_id, document_ids);

  gap := case when jsonb_array_length(sources) = 0
    then 'prior_snapshot_has_no_current_sources' else null end;

  prior := jsonb_build_object(
    'current_cutoff', p_cutoff,
    -- The previous published snapshot id is the provenance anchor; the
    -- automatic path has no manual review row to point at.
    'review', jsonb_build_object(
      'id', previous.id, 'reporting_period', previous.cutoff,
      'cutoff_precision', 'date', 'status', 'findings_ready'),
    'sources', sources,
    'observation_decisions', decisions,
    'gap_reason', gap);
  return prior || jsonb_build_object(
    'fingerprint', encode(sha256(convert_to(prior::text, 'UTF8')), 'hex'));
end;
$$;

--
-- Name: assurance_assessment_reference(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_assessment_reference(p_project_id uuid, p_cutoff date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  baselines jsonb;
  mappings jsonb;
  rule jsonb;
  previous_id uuid;
  previous_cutoff date;
  refs jsonb;
  versions jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', b.id, 'scope_level', b.scope_level, 'scope_label', b.scope_label,
    'amount', b.amount, 'currency', b.currency, 'effective_date', b.effective_date,
    'observation_id', b.observation_id, 'source_document_id', b.source_document_id,
    'approved_at', b.approved_at) order by b.id), '[]'::jsonb)
  into baselines
  from public.cost_baselines b
  where b.project_id = p_project_id and b.state = 'accepted'
    and b.effective_date <= p_cutoff;

  select coalesce(jsonb_agg(jsonb_build_object(
      'kind', m.kind, 'id', m.id, 'source_label', m.source_label,
      'canonical_label', m.canonical_label, 'accepted_at', m.accepted_at) order by m.kind, m.id), '[]'::jsonb)
  into mappings
  from (
    select 'wbs' as kind, w.id, w.source_label, w.canonical_label, w.accepted_at
      from public.wbs_mappings w where w.project_id = p_project_id and w.state = 'accepted'
    union all
    select 'milestone', m.id, m.source_label, m.canonical_label, m.accepted_at
      from public.milestone_mappings m where m.project_id = p_project_id and m.state = 'accepted'
    union all
    select 'risk_identity', r.id, r.source_label, r.canonical_label, r.accepted_at
      from public.risk_identity_mappings r where r.project_id = p_project_id and r.state = 'accepted'
    union all
    select 'risk_scale', s.id, s.source_label, s.canonical_label, s.accepted_at
      from public.risk_scale_mappings s where s.project_id = p_project_id and s.state = 'accepted'
  ) m;

  select jsonb_build_object(
    'id', r.id, 'rule_version', r.rule_version, 'thresholds', r.thresholds,
    'note', r.note, 'approved_by', r.approved_by, 'approved_at', r.approved_at)
  into rule
  from public.progress_rag_rules r
  where r.project_id = p_project_id and r.state = 'active';

  select s.id, s.cutoff into previous_id, previous_cutoff
  from public.assurance_assessment_snapshots s
  where s.project_id = p_project_id and s.superseded_at is null
    and s.cutoff < p_cutoff and s.status in ('partial', 'complete')
  order by s.cutoff desc limit 1;

  refs := jsonb_build_object(
    'cost_baselines', baselines, 'mappings', mappings, 'progress_rag_rule', rule,
    'previous_snapshot_id', previous_id, 'previous_snapshot_cutoff', previous_cutoff);
  versions := jsonb_build_object(
    'cost_baseline_ids', coalesce((select jsonb_agg(b.value->'id' order by b.value->>'id')
      from jsonb_array_elements(baselines) b(value)), '[]'::jsonb),
    'mapping_ids', coalesce((select jsonb_agg(m.value->'id' order by m.value->>'id')
      from jsonb_array_elements(mappings) m(value)), '[]'::jsonb),
    'progress_rag_rule_id', rule->'id',
    'progress_rag_rule_version', rule->>'rule_version',
    'previous_snapshot_id', previous_id);
  return jsonb_build_object(
    'fingerprint', encode(sha256(convert_to(refs::text, 'UTF8')), 'hex'),
    'versions', versions, 'references', refs);
end;
$$;

--
-- Name: assurance_automatic_report_snapshot(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_automatic_report_snapshot(p_project_id uuid, p_cutoff date) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  summary jsonb := public.assurance_automatic_report_summary(p_project_id, p_cutoff);
  results jsonb;
begin
  select s.metadata->'results' into results
  from public.assurance_assessment_snapshots s
  where s.id = split_part(summary->>'snapshotId', ':', 2)::uuid and s.project_id = p_project_id;
  if results is null or results = '{}'::jsonb then return summary; end if;

  return summary || jsonb_build_object('details', jsonb_build_object(
    'milestones', results->'schedule_milestone_comparisons',
    'progress', results->'progress_computed_statuses',
    'reportedRag', results->'progress_source_rag_claims',
    'risks', results->'risk_item_findings',
    'unidentifiedRisks', results->'risk_unidentified_items'
  ));
end;
$$;

--
-- Name: assurance_automatic_report_summary(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_automatic_report_summary(p_project_id uuid, p_cutoff date) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  snapshot_row public.assurance_assessment_snapshots%rowtype;
  evidence jsonb;
  assessed jsonb;
  missing jsonb;
  acts jsonb;
  derived jsonb;
begin
  select * into snapshot_row
    from public.assurance_assessment_snapshots s
    where s.project_id = p_project_id and s.cutoff = p_cutoff
      and s.superseded_at is null
    order by s.generation desc limit 1;
  if not found then
    raise exception 'No published automatic assessment exists for this cut-off.';
  end if;

  -- Concrete bound documents with their source version, never table names.
  -- A snapshot's source_versions row carries the content hash each document
  -- was read at; the join proves the document still belongs to the project.
  select coalesce(jsonb_agg(jsonb_build_object(
      'label', 'Evidence document',
      'source', 'documents:' || coalesce(sv->>'document_id', 'unknown'),
      'documentId', sv->>'document_id',
      'documentName', d.file_name,
      'evidenceRole', sv->>'role',
      'contentHash', sv->>'content_hash',
      'parserVersion', sv->>'parser_version',
      'contractVersion', sv->>'contract_version'
    ) order by sv->>'role', sv->>'document_id'), '[]'::jsonb)
    into evidence
    from public.assurance_assessment_snapshots s
    cross join lateral jsonb_array_elements(s.source_versions) as sv
    left join public.documents d
      on d.id::text = sv->>'document_id' and d.project_id = p_project_id
    where s.id = snapshot_row.id;

  select coalesce(jsonb_agg(jsonb_build_object(
        'domain', f->>'domain', 'condition', f->>'condition', 'headline', f->>'headline',
        'explanation', f->>'explanation', 'confirmationState', 'ai_extracted'
      ) order by f->>'domain'), '[]'::jsonb)
    into assessed
    from jsonb_array_elements(snapshot_row.findings) as f
    where f->>'condition' <> 'more_evidence_required';

  select coalesce(jsonb_agg(jsonb_build_object('domain', f->>'domain', 'reason', f->>'headline')
      order by f->>'domain'), '[]'::jsonb)
    into missing
    from jsonb_array_elements(snapshot_row.findings) as f
    where f->>'condition' = 'more_evidence_required';

  select coalesce(jsonb_agg(jsonb_build_object('title', a->>'title', 'ownerName', null,
      'dueDate', null, 'status', a->>'status') order by a->>'priority' desc), '[]'::jsonb)
    into acts
    from jsonb_array_elements(snapshot_row.actions) as a;

  select jsonb_build_object(
      'snapshot_documents', (select count(*) from jsonb_array_elements(coalesce(snapshot_row.source_versions, '[]'::jsonb))),
      'assessed_domains', jsonb_array_length(assessed),
      'evidence_gaps', jsonb_array_length(missing),
      'critical_conditions', (select count(*) from jsonb_array_elements(snapshot_row.findings) f
        where f->>'condition' = 'critical'),
      'actions', jsonb_array_length(acts),
      'confirmed_findings', 0
    ) into derived;

  return jsonb_build_object(
    'snapshotId', 'assessment:' || snapshot_row.id,
    'snapshotVersion', 'assessment:' || snapshot_row.id,
    'snapshotCutoff', snapshot_row.cutoff,
    'cutoffLabel', to_char(snapshot_row.cutoff, 'FMMonth YYYY'),
    'reviewId', null,
    'evidenceCount', (select count(*) from jsonb_array_elements(coalesce(snapshot_row.source_versions, '[]'::jsonb))),
    'values', assessed,
    'gaps', missing,
    'actions', acts,
    'sources', jsonb_build_array(jsonb_build_object(
      'label', 'Automatic assessment snapshot',
      'source', 'assurance_assessment_snapshots:' || snapshot_row.id || '#' || snapshot_row.generation,
      'snapshotStatus', snapshot_row.status)) || evidence,
    'counts', derived,
    'assessmentStatus', snapshot_row.status,
    'fingerprint', snapshot_row.fingerprint,
    'attemptId', snapshot_row.attempt_id,
    'generation', snapshot_row.generation);
end;
$$;

--
-- Name: assurance_chunk_contains_label(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_chunk_contains_label(p_chunk text, p_label text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select btrim(normalized.label) <> ''
    and position(' ' || normalized.label || ' ' in ' ' || normalized.chunk || ' ') > 0
  from (
    select
      btrim(regexp_replace(lower(coalesce(p_chunk, '')), '[^[:alnum:]]+', ' ', 'g')) as chunk,
      btrim(regexp_replace(lower(coalesce(p_label, '')), '[^[:alnum:]]+', ' ', 'g')) as label
  ) normalized;
$$;

--
-- Name: assurance_claim_risk_mappings(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_claim_risk_mappings(p_project_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  identity_mappings jsonb;
  scale_mappings jsonb;
begin
  perform 1 from public.projects where id = p_project_id for share;
  if not found then raise exception 'Project was not found.'; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'project_id', m.project_id, 'source_label', m.source_label,
      'canonical_label', m.canonical_label, 'state', m.state,
      'proposed_by_model', m.proposed_by_model, 'note', m.note,
      'created_by', m.created_by, 'accepted_by', m.accepted_by, 'accepted_at', m.accepted_at
    ) order by m.id), '[]'::jsonb)
    into identity_mappings
  from public.risk_identity_mappings m
  where m.project_id = p_project_id and m.state = 'accepted';
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'project_id', m.project_id, 'source_label', m.source_label,
      'canonical_label', m.canonical_label, 'state', m.state,
      'proposed_by_model', m.proposed_by_model, 'note', m.note,
      'created_by', m.created_by, 'accepted_by', m.accepted_by, 'accepted_at', m.accepted_at
    ) order by m.id), '[]'::jsonb)
    into scale_mappings
  from public.risk_scale_mappings m
  where m.project_id = p_project_id and m.state = 'accepted';

  return jsonb_build_object(
    'risk_identity_mappings', identity_mappings,
    'risk_scale_mappings', scale_mappings
  );
end;
$$;

--
-- Name: assurance_observation_decisions_snapshot(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_observation_decisions_snapshot(p_project_id uuid, p_review_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare decisions jsonb;
begin
  with matched as (
    select d.id, d.target_type, d.document_id, d.source_content_hash, d.parser_version, d.contract_version,
      d.observation_fingerprint, d.decision, d.corrected_observation, d.reason,
      d.decided_by, d.decided_at,
      (select coalesce(jsonb_agg(o.id order by o.id), '[]'::jsonb)
      from public.assurance_observations o
      where o.project_id = d.project_id and o.document_id = d.document_id
        and o.source_content_hash = d.source_content_hash
        and o.parser_version = d.parser_version
        and o.contract_version = d.contract_version
        and o.observation_fingerprint = d.observation_fingerprint) as observation_ids,
      (select coalesce(jsonb_agg(c.id order by c.id), '[]'::jsonb)
      from public.cost_observations c
      where c.project_id = d.project_id and c.document_id = d.document_id
        and c.source_content_hash = d.source_content_hash
        and c.parser_version = d.parser_version
        and c.contract_version = d.contract_version
        and c.observation_fingerprint = d.observation_fingerprint) as cost_observation_ids
    from public.assurance_observation_decisions d
    where d.project_id = p_project_id
      and exists (
        select 1 from public.assurance_review_documents l
        where l.document_id = d.document_id and l.review_id = p_review_id
          and l.project_id = p_project_id
      )
      -- The decision applies only while the document's current source version
      -- is still the version the decision was recorded against; a superseded
      -- version drops it from the snapshot so analyses invalidate.
      and exists (
        select 1 from public.documents doc
        where doc.id = d.document_id and doc.project_id = d.project_id
          and doc.content_hash = d.source_content_hash
          and doc.assurance_observation_parser_version = d.parser_version
          and doc.assurance_observation_contract_version = d.contract_version
      )
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id,
    'target_type', m.target_type,
    'document_id', m.document_id,
    'source_content_hash', m.source_content_hash,
    'parser_version', m.parser_version,
    'contract_version', m.contract_version,
    'observation_fingerprint', m.observation_fingerprint,
    'decision', m.decision,
    'corrected_observation', m.corrected_observation,
    'reason', m.reason,
    'decided_by', m.decided_by,
    'decided_at', m.decided_at,
    'observation_ids', m.observation_ids,
    'cost_observation_ids', m.cost_observation_ids
  ) order by m.document_id, m.target_type, m.observation_fingerprint, m.id), '[]'::jsonb)
  into decisions
  from matched m
  where jsonb_array_length(m.observation_ids) > 0 or jsonb_array_length(m.cost_observation_ids) > 0;

  return jsonb_build_object(
    'fingerprint', encode(sha256(convert_to(decisions::text, 'UTF8')), 'hex'),
    'decisions', decisions
  );
end;
$$;

--
-- Name: assurance_prior_risk_snapshot(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_prior_risk_snapshot(p_project_id uuid, p_review_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  current_review public.assurance_reviews%rowtype;
  previous_review public.assurance_reviews%rowtype;
  current_cutoff date;
  previous_cutoff date;
  nearest_count integer;
  linked_count integer;
  valid_linked_count integer;
  unknown_cutoffs jsonb;
  nearest_reviews jsonb;
  linked_sources jsonb;
  sources jsonb;
  decisions jsonb;
  prior jsonb;
  gap text;
begin
  perform 1 from public.projects where id = p_project_id for share;
  if not found then raise exception 'Project was not found.'; end if;
  -- Source/link writes acquire this project lock before their invalidation can
  -- commit; review-row edits are fenced by their post-write invalidation.
  select * into current_review from public.assurance_reviews r
    where r.id = p_review_id and r.project_id = p_project_id;
  if not found then raise exception 'Assurance review was not found in this project.'; end if;
  current_cutoff := case current_review.cutoff_precision
    when 'date' then current_review.reporting_period
    when 'month' then (date_trunc('month', current_review.reporting_period::timestamp)
      + interval '1 month - 1 day')::date
    else null end;
  if current_cutoff is null then
    prior := jsonb_build_object('current_cutoff', null, 'review', null, 'sources', '[]'::jsonb,
      'observation_decisions', '[]'::jsonb, 'gap_reason', 'current_review_cutoff_not_provable');
    return prior || jsonb_build_object('fingerprint', encode(sha256(convert_to(prior::text, 'UTF8')), 'hex'));
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'reporting_period', r.reporting_period,
      'cutoff_precision', r.cutoff_precision) order by r.id), '[]'::jsonb)
    into unknown_cutoffs
    from public.assurance_reviews r
    where r.project_id = p_project_id and r.id <> p_review_id
      and r.status in ('findings_ready', 'report_draft', 'approved')
      and r.cutoff_precision not in ('date', 'month')
      and r.reporting_period <= current_review.reporting_period
      and exists (select 1 from public.assurance_review_documents l
        where l.project_id = p_project_id and l.review_id = r.id and l.evidence_role = 'current');
  if jsonb_array_length(unknown_cutoffs) > 0 then
    prior := jsonb_build_object('current_cutoff', current_cutoff, 'review', null, 'sources', '[]'::jsonb,
      'observation_decisions', '[]'::jsonb, 'gap_reason', 'prior_review_cutoff_not_provable',
      'unorderable_reviews', unknown_cutoffs);
    return prior || jsonb_build_object('fingerprint', encode(sha256(convert_to(prior::text, 'UTF8')), 'hex'));
  end if;

  select max(cutoff) into previous_cutoff from (
    select case r.cutoff_precision
      when 'date' then r.reporting_period
      when 'month' then (date_trunc('month', r.reporting_period::timestamp)
        + interval '1 month - 1 day')::date
      else null end as cutoff
    from public.assurance_reviews r
    where r.project_id = p_project_id and r.id <> p_review_id
      and r.status in ('findings_ready', 'report_draft', 'approved')
      and exists (select 1 from public.assurance_review_documents l
        where l.project_id = p_project_id and l.review_id = r.id and l.evidence_role = 'current')
  ) candidates
  where cutoff is not null and cutoff < current_cutoff;
  if previous_cutoff is null then
    prior := jsonb_build_object('current_cutoff', current_cutoff, 'review', null, 'sources', '[]'::jsonb,
      'observation_decisions', '[]'::jsonb, 'gap_reason', 'no_prior_current_review');
    return prior || jsonb_build_object('fingerprint', encode(sha256(convert_to(prior::text, 'UTF8')), 'hex'));
  end if;

  select count(*) into nearest_count from public.assurance_reviews r
  where r.project_id = p_project_id and r.id <> p_review_id
    and r.status in ('findings_ready', 'report_draft', 'approved')
    and case r.cutoff_precision
      when 'date' then r.reporting_period
      when 'month' then (date_trunc('month', r.reporting_period::timestamp)
        + interval '1 month - 1 day')::date
      else null end = previous_cutoff
    and exists (select 1 from public.assurance_review_documents l
      where l.project_id = p_project_id and l.review_id = r.id and l.evidence_role = 'current');
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'reporting_period', r.reporting_period,
      'cutoff_precision', r.cutoff_precision) order by r.id), '[]'::jsonb)
    into nearest_reviews
    from public.assurance_reviews r
    where r.project_id = p_project_id and r.id <> p_review_id
      and r.status in ('findings_ready', 'report_draft', 'approved')
      and case r.cutoff_precision
        when 'date' then r.reporting_period
        when 'month' then (date_trunc('month', r.reporting_period::timestamp)
          + interval '1 month - 1 day')::date
        else null end = previous_cutoff
      and exists (select 1 from public.assurance_review_documents l
        where l.project_id = p_project_id and l.review_id = r.id and l.evidence_role = 'current');
  if nearest_count <> 1 then
    prior := jsonb_build_object('current_cutoff', current_cutoff, 'review', null, 'sources', '[]'::jsonb,
      'observation_decisions', '[]'::jsonb, 'gap_reason', 'ambiguous_prior_review_cutoff',
      'nearest_reviews', nearest_reviews);
    return prior || jsonb_build_object('fingerprint', encode(sha256(convert_to(prior::text, 'UTF8')), 'hex'));
  end if;

  select r.* into previous_review from public.assurance_reviews r
  where r.project_id = p_project_id and r.id = (nearest_reviews->0->>'id')::uuid;
  select count(*), count(*) filter (where d.id is not null and d.content_hash is not null
      and d.assurance_observation_parser_version is not null
      and d.assurance_observation_contract_version is not null
      and d.processing_status in ('completed', 'needs_review'))
    into linked_count, valid_linked_count
    from public.assurance_review_documents l
    left join public.documents d on d.id = l.document_id and d.project_id = p_project_id
    where l.project_id = p_project_id and l.review_id = previous_review.id and l.evidence_role = 'current';
  select coalesce(jsonb_agg(jsonb_build_object(
      'project_id', l.project_id, 'review_id', l.review_id, 'document_id', l.document_id, 'evidence_role', l.evidence_role,
      'added_by', l.added_by,
      'document', case when d.id is null then null else jsonb_build_object(
        'id', d.id, 'project_id', d.project_id, 'title', d.title, 'content_hash', d.content_hash,
        'parser_version', d.assurance_observation_parser_version,
        'contract_version', d.assurance_observation_contract_version,
        'processing_status', d.processing_status) end
    ) order by l.document_id), '[]'::jsonb)
    into linked_sources
    from public.assurance_review_documents l
    left join public.documents d on d.id = l.document_id and d.project_id = p_project_id
    where l.project_id = p_project_id and l.review_id = previous_review.id and l.evidence_role = 'current';

  if linked_count = 0 then
    gap := 'prior_review_has_no_current_sources';
    sources := '[]'::jsonb;
    decisions := '[]'::jsonb;
  elsif valid_linked_count <> linked_count then
    gap := 'prior_source_version_unavailable';
    sources := '[]'::jsonb;
    decisions := '[]'::jsonb;
  else
    select coalesce(jsonb_agg(jsonb_build_object(
        'project_id', d.project_id, 'document_id', d.id, 'role', 'current', 'title', d.title,
        'source_version', jsonb_build_object('content_hash', d.content_hash,
          'parser_version', d.assurance_observation_parser_version,
          'contract_version', d.assurance_observation_contract_version),
        'cost_observations', '[]'::jsonb,
        'assurance_observations', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', o.id, 'project_id', o.project_id, 'document_id', o.document_id,
            'source_content_hash', o.source_content_hash, 'parser_version', o.parser_version,
            'contract_version', o.contract_version, 'observation_fingerprint', o.observation_fingerprint,
            'domain', o.domain, 'observation_type', o.observation_type, 'observation', o.observation,
            'evidence_chunk_index', o.evidence_chunk_index, 'excerpt', o.excerpt,
            'page_number', o.page_number, 'section_label', o.section_label, 'source_location', o.source_location
          ) order by o.domain, o.observation_type, o.evidence_chunk_index, o.id)
          from public.assurance_observations o
          where o.project_id = p_project_id and o.document_id = d.id and o.domain = 'risk'
            and o.source_content_hash = d.content_hash
            and o.parser_version = d.assurance_observation_parser_version
            and o.contract_version = d.assurance_observation_contract_version
        ), '[]'::jsonb),
        'assurance_observation_coverage', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', c.id, 'project_id', c.project_id, 'document_id', c.document_id,
            'source_content_hash', c.source_content_hash, 'parser_version', c.parser_version,
            'contract_version', c.contract_version, 'domain', c.domain, 'state', c.state,
            'total_groups', c.total_groups, 'processed_groups', c.processed_groups, 'reason', c.reason
          ) order by c.id)
          from public.assurance_observation_coverage c
          where c.project_id = p_project_id and c.document_id = d.id and c.domain = 'risk'
            and c.source_content_hash = d.content_hash
            and c.parser_version = d.assurance_observation_parser_version
            and c.contract_version = d.assurance_observation_contract_version
        ), '[]'::jsonb)
      ) order by d.id), '[]'::jsonb)
      into sources
      from public.assurance_review_documents l
      join public.documents d on d.id = l.document_id and d.project_id = p_project_id
      where l.project_id = p_project_id and l.review_id = previous_review.id and l.evidence_role = 'current';

    select coalesce(jsonb_agg(jsonb_build_object(
        'id', dec.id, 'project_id', dec.project_id, 'target_type', dec.target_type, 'document_id', dec.document_id,
        'source_content_hash', dec.source_content_hash, 'parser_version', dec.parser_version,
        'contract_version', dec.contract_version, 'observation_fingerprint', dec.observation_fingerprint,
        'decision', dec.decision, 'corrected_observation', dec.corrected_observation,
        'reason', dec.reason, 'decided_by', dec.decided_by, 'decided_at', dec.decided_at,
        'observation_ids', matched.observation_ids
      ) order by dec.document_id, dec.observation_fingerprint, dec.id), '[]'::jsonb)
      into decisions
      from public.assurance_observation_decisions dec
      join public.documents d on d.id = dec.document_id and d.project_id = p_project_id
      cross join lateral (
        select coalesce(jsonb_agg(o.id order by o.id), '[]'::jsonb) as observation_ids
        from public.assurance_observations o
        where o.project_id = p_project_id and o.document_id = d.id and o.domain = 'risk'
          and o.source_content_hash = dec.source_content_hash
          and o.parser_version = dec.parser_version and o.contract_version = dec.contract_version
          and o.observation_fingerprint = dec.observation_fingerprint
      ) matched
      where dec.project_id = p_project_id and dec.target_type = 'assurance'
        and dec.document_id in (select l.document_id from public.assurance_review_documents l
          where l.project_id = p_project_id and l.review_id = previous_review.id and l.evidence_role = 'current')
        and dec.source_content_hash = d.content_hash
        and dec.parser_version = d.assurance_observation_parser_version
        and dec.contract_version = d.assurance_observation_contract_version
        and jsonb_array_length(matched.observation_ids) > 0;
    gap := null;
  end if;

  prior := jsonb_build_object(
    'current_cutoff', current_cutoff,
    'review', jsonb_build_object('id', previous_review.id, 'project_id', previous_review.project_id,
      'reporting_period', previous_review.reporting_period, 'cutoff_precision', previous_review.cutoff_precision,
      'status', 'eligible'),
    'sources', sources, 'observation_decisions', decisions, 'gap_reason', gap,
    'nearest_reviews', nearest_reviews, 'linked_sources', linked_sources
  );
  return prior || jsonb_build_object('fingerprint', encode(sha256(convert_to(prior::text, 'UTF8')), 'hex'));
end;
$$;

--
-- Name: assurance_progress_decisions_snapshot(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_progress_decisions_snapshot(p_project_id uuid, p_review_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare decisions jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', d.id,
    'groupKey', d.group_key,
    'periodKey', d.period_key,
    'role', d.role,
    'candidateFingerprint', d.candidate_fingerprint,
    'selectedSourceKey', d.selected_source_key,
    'selectedObservationId', d.selected_observation_id,
    'selectedDocumentId', d.selected_document_id,
    'sourceContentHash', d.source_content_hash,
    'parserVersion', d.parser_version,
    'contractVersion', d.contract_version,
    'evidenceChunkIndex', d.evidence_chunk_index,
    'reason', d.reason,
    'decidedBy', d.decided_by,
    'decidedAt', d.decided_at
  ) order by d.decided_at, d.id), '[]'::jsonb)
  into decisions
  from public.assurance_progress_decisions d
  where d.project_id = p_project_id and d.review_id = p_review_id;

  return jsonb_build_object(
    'fingerprint', encode(sha256(convert_to(decisions::text, 'UTF8')), 'hex'),
    'decisions', decisions
  );
end;
$$;

--
-- Name: assurance_reference_snapshot(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_reference_snapshot(p_project_id uuid, p_review_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare refs jsonb; mappings jsonb; reference_values jsonb; reference_versions jsonb;
begin
  refs := public.assurance_reference_snapshot_without_claim_risk_mappings(p_project_id, p_review_id);
  mappings := public.assurance_claim_risk_mappings(p_project_id);
  reference_values := coalesce(refs->'references', '{}'::jsonb) ||
    jsonb_build_object('risk_mappings', mappings);
  reference_versions := coalesce(refs->'versions', '{}'::jsonb) || jsonb_build_object(
    'risk_identity_mapping_ids', coalesce((select jsonb_agg(entry.value->'id' order by entry.value->>'id')
      from jsonb_array_elements(mappings->'risk_identity_mappings') as entry(value)), '[]'::jsonb),
    'risk_scale_mapping_ids', coalesce((select jsonb_agg(entry.value->'id' order by entry.value->>'id')
      from jsonb_array_elements(mappings->'risk_scale_mappings') as entry(value)), '[]'::jsonb));
  return refs || jsonb_build_object(
    'fingerprint', encode(sha256(convert_to(jsonb_build_array(refs->>'fingerprint', mappings)::text, 'UTF8')), 'hex'),
    'versions', reference_versions,
    'references', reference_values,
    'risk_mappings', mappings);
end;
$$;

--
-- Name: assurance_reference_snapshot_without_claim_risk_mappings(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_reference_snapshot_without_claim_risk_mappings(p_project_id uuid, p_review_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  refs jsonb;
  rule jsonb;
  reference_values jsonb;
  reference_versions jsonb;
begin
  refs := public.assurance_reference_snapshot_without_progress_rag_rule(p_project_id, p_review_id);
  select jsonb_build_object(
    'id', r.id,
    'rule_version', r.rule_version,
    'thresholds', r.thresholds,
    'note', r.note,
    'approved_by', r.approved_by,
    'approved_at', r.approved_at
  )
  into rule
  from public.progress_rag_rules r
  where r.project_id = p_project_id and r.state = 'active';

  reference_values := coalesce(refs->'references', '{}'::jsonb) ||
    jsonb_build_object('progress_rag_rule', rule);
  reference_versions := coalesce(refs->'versions', '{}'::jsonb) ||
    jsonb_build_object(
      'progress_rag_rule_id', rule->'id',
      'progress_rag_rule_version', rule->'rule_version'
    );
  return refs || jsonb_build_object(
    'fingerprint', encode(sha256(convert_to(jsonb_build_array(
      refs->>'fingerprint', rule
    )::text, 'UTF8')), 'hex'),
    'versions', reference_versions,
    'references', reference_values,
    'progress_rag_rule', rule
  );
end;
$$;

--
-- Name: assurance_reference_snapshot_without_prior_risk_snapshot(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_reference_snapshot_without_prior_risk_snapshot(p_project_id uuid, p_review_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  period_start date;
  period_end date;
  observations jsonb;
  baselines jsonb;
  wbs_mappings jsonb;
  milestone_mappings jsonb;
  risk_identity_mappings jsonb;
  risk_scale_mappings jsonb;
  refs jsonb;
  versions jsonb;
begin
  perform 1 from public.projects where id = p_project_id for share;
  if not found then raise exception 'Project was not found.'; end if;
  select r.reporting_period,
    case when r.cutoff_precision = 'date' then r.reporting_period
         else (date_trunc('month', r.reporting_period::timestamp) + interval '1 month - 1 day')::date
    end
    into period_start, period_end
    from public.assurance_reviews r where r.id = p_review_id and r.project_id = p_project_id;
  if not found then raise exception 'Assurance review was not found in this project.'; end if;

  perform b.id from public.cost_baselines b
    where b.project_id = p_project_id and b.effective_date <= period_end
      and b.state in ('accepted', 'superseded')
    order by b.id for share of b;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', selected.id, 'scope_level', selected.scope_level, 'scope_label', selected.scope_label,
      'amount', selected.amount, 'currency', selected.currency, 'effective_date', selected.effective_date,
      'observation_id', selected.observation_id, 'source_document_id', selected.source_document_id,
      'approved_by', selected.approved_by, 'approval_note', selected.approval_note,
      'approved_at', selected.approved_at
    ) order by selected.scope_level, selected.scope_label nulls first), '[]'::jsonb)
    into baselines
    from (
      select distinct on (b.scope_level, b.scope_label)
        b.id, b.scope_level, b.scope_label, b.amount, b.currency, b.effective_date,
        b.observation_id, b.source_document_id, b.approved_by, b.approval_note, b.approved_at
      from public.cost_baselines b
      where b.project_id = p_project_id and b.effective_date <= period_end
        and b.state in ('accepted', 'superseded')
      order by b.scope_level, b.scope_label, b.approved_at desc, b.id desc
    ) selected;

  perform o.id from public.cost_observations o
    where o.project_id = p_project_id and (
      exists (
        select 1 from public.assurance_review_documents l
        where l.project_id = p_project_id and l.review_id = p_review_id and l.document_id = o.document_id
      )
      or o.id in (
        select b.observation_id from (
          select distinct on (cb.scope_level, cb.scope_label) cb.observation_id, cb.scope_level, cb.scope_label
          from public.cost_baselines cb
          where cb.project_id = p_project_id and cb.effective_date <= period_end
            and cb.state in ('accepted', 'superseded')
          order by cb.scope_level, cb.scope_label, cb.approved_at desc, cb.id desc
        ) b where b.observation_id is not null
      )
    ) order by o.id for share of o;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', o.id, 'document_id', o.document_id, 'evidence_role', l.evidence_role,
      'measure', o.measure, 'source_value', o.source_value, 'normalized_amount', o.normalized_amount,
      'currency', o.currency, 'scope_level', o.scope_level, 'scope_label', o.scope_label,
      'period_label', o.period_label, 'as_of_date', o.as_of_date, 'status_label', o.status_label,
      'evidence_chunk_index', o.evidence_chunk_index, 'excerpt', o.excerpt,
      'page_number', o.page_number, 'section_label', o.section_label, 'source_location', o.source_location
    ) order by o.document_id, o.measure, o.scope_label nulls first, o.evidence_chunk_index, o.id), '[]'::jsonb)
    into observations
    from public.cost_observations o
    left join public.assurance_review_documents l
      on l.project_id = p_project_id and l.review_id = p_review_id and l.document_id = o.document_id
    where o.project_id = p_project_id and (
      l.document_id is not null
      or o.id in (
        select b.observation_id from (
          select distinct on (cb.scope_level, cb.scope_label) cb.observation_id, cb.scope_level, cb.scope_label
          from public.cost_baselines cb
          where cb.project_id = p_project_id and cb.effective_date <= period_end
            and cb.state in ('accepted', 'superseded')
          order by cb.scope_level, cb.scope_label, cb.approved_at desc, cb.id desc
        ) b where b.observation_id is not null
      )
    );

  perform m.id from public.wbs_mappings m
    where m.project_id = p_project_id and m.state = 'accepted'
      and (
        exists (
          select 1 from public.cost_observations o
          join public.assurance_review_documents l on l.project_id = p_project_id
            and l.review_id = p_review_id and l.document_id = o.document_id
          where o.project_id = p_project_id and o.scope_level = 'wbs' and o.scope_label = m.source_label
        )
        or exists (
          select 1 from public.cost_baselines b
          where b.project_id = p_project_id and b.scope_level = 'wbs'
            and b.scope_label = m.source_label and b.effective_date <= period_end
            and b.state in ('accepted', 'superseded')
        )
      ) order by m.id for share of m;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'source_label', m.source_label, 'canonical_label', m.canonical_label,
      'note', m.note, 'created_by', m.created_by, 'accepted_by', m.accepted_by, 'accepted_at', m.accepted_at
    ) order by m.source_label, m.id), '[]'::jsonb)
    into wbs_mappings
    from public.wbs_mappings m
    where m.project_id = p_project_id and m.state = 'accepted'
      and (
        exists (
          select 1 from public.cost_observations o
          join public.assurance_review_documents l on l.project_id = p_project_id
            and l.review_id = p_review_id and l.document_id = o.document_id
          where o.project_id = p_project_id and o.scope_level = 'wbs' and o.scope_label = m.source_label
        )
        or exists (
          select 1 from public.cost_baselines b
          where b.project_id = p_project_id and b.scope_level = 'wbs'
            and b.scope_label = m.source_label and b.effective_date <= period_end
            and b.state in ('accepted', 'superseded')
        )
      );

  perform m.id from public.milestone_mappings m
    where m.project_id = p_project_id and m.state = 'accepted'
      and exists (
        select 1 from public.document_chunks c
        join public.assurance_review_documents l on l.project_id = p_project_id
          and l.review_id = p_review_id and l.document_id = c.document_id
        where c.project_id = p_project_id and public.assurance_chunk_contains_label(c.chunk_text, m.source_label)
      ) order by m.id for share of m;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'source_label', m.source_label, 'canonical_label', m.canonical_label,
      'note', m.note, 'created_by', m.created_by, 'accepted_by', m.accepted_by, 'accepted_at', m.accepted_at
    ) order by m.source_label, m.id), '[]'::jsonb)
    into milestone_mappings
    from public.milestone_mappings m
    where m.project_id = p_project_id and m.state = 'accepted'
      and exists (
        select 1 from public.document_chunks c
        join public.assurance_review_documents l on l.project_id = p_project_id
          and l.review_id = p_review_id and l.document_id = c.document_id
        where c.project_id = p_project_id and public.assurance_chunk_contains_label(c.chunk_text, m.source_label)
      );

  perform m.id from public.risk_identity_mappings m
    where m.project_id = p_project_id and m.state = 'accepted'
      and exists (
        select 1 from public.document_chunks c
        join public.assurance_review_documents l on l.project_id = p_project_id
          and l.review_id = p_review_id and l.document_id = c.document_id
        where c.project_id = p_project_id and public.assurance_chunk_contains_label(c.chunk_text, m.source_label)
      ) order by m.id for share of m;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'source_label', m.source_label, 'canonical_label', m.canonical_label,
      'note', m.note, 'created_by', m.created_by, 'accepted_by', m.accepted_by, 'accepted_at', m.accepted_at
    ) order by m.source_label, m.id), '[]'::jsonb)
    into risk_identity_mappings
    from public.risk_identity_mappings m
    where m.project_id = p_project_id and m.state = 'accepted'
      and exists (
        select 1 from public.document_chunks c
        join public.assurance_review_documents l on l.project_id = p_project_id
          and l.review_id = p_review_id and l.document_id = c.document_id
        where c.project_id = p_project_id and public.assurance_chunk_contains_label(c.chunk_text, m.source_label)
      );

  perform m.id from public.risk_scale_mappings m
    where m.project_id = p_project_id and m.state = 'accepted'
      and exists (
        select 1 from public.document_chunks c
        join public.assurance_review_documents l on l.project_id = p_project_id
          and l.review_id = p_review_id and l.document_id = c.document_id
        where c.project_id = p_project_id and public.assurance_chunk_contains_label(c.chunk_text, m.source_label)
      ) order by m.id for share of m;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'source_label', m.source_label, 'canonical_label', m.canonical_label,
      'note', m.note, 'created_by', m.created_by, 'accepted_by', m.accepted_by, 'accepted_at', m.accepted_at
    ) order by m.source_label, m.id), '[]'::jsonb)
    into risk_scale_mappings
    from public.risk_scale_mappings m
    where m.project_id = p_project_id and m.state = 'accepted'
      and exists (
        select 1 from public.document_chunks c
        join public.assurance_review_documents l on l.project_id = p_project_id
          and l.review_id = p_review_id and l.document_id = c.document_id
        where c.project_id = p_project_id and public.assurance_chunk_contains_label(c.chunk_text, m.source_label)
      );

  refs := jsonb_build_object(
    'reporting_period', period_start, 'period_end', period_end,
    'cost_observations', observations, 'cost_baselines', baselines,
    'wbs_mappings', wbs_mappings, 'milestone_mappings', milestone_mappings,
    'risk_identity_mappings', risk_identity_mappings, 'risk_scale_mappings', risk_scale_mappings
  );

  versions := jsonb_build_object(
    'cost_observation_ids', coalesce((select jsonb_agg(entry.value->'id' order by entry.value->>'id')
      from jsonb_array_elements(observations) as entry(value)), '[]'::jsonb),
    'cost_baseline_ids', coalesce((select jsonb_agg(entry.value->'id' order by entry.value->>'id')
      from jsonb_array_elements(baselines) as entry(value)), '[]'::jsonb),
    'wbs_mapping_ids', coalesce((select jsonb_agg(entry.value->'id' order by entry.value->>'id')
      from jsonb_array_elements(wbs_mappings) as entry(value)), '[]'::jsonb),
    'milestone_mapping_ids', coalesce((select jsonb_agg(entry.value->'id' order by entry.value->>'id')
      from jsonb_array_elements(milestone_mappings) as entry(value)), '[]'::jsonb),
    'risk_identity_mapping_ids', coalesce((select jsonb_agg(entry.value->'id' order by entry.value->>'id')
      from jsonb_array_elements(risk_identity_mappings) as entry(value)), '[]'::jsonb),
    'risk_scale_mapping_ids', coalesce((select jsonb_agg(entry.value->'id' order by entry.value->>'id')
      from jsonb_array_elements(risk_scale_mappings) as entry(value)), '[]'::jsonb)
  );
  return jsonb_build_object(
    'fingerprint', encode(sha256(convert_to(refs::text, 'UTF8')), 'hex'),
    'versions', versions,
    'references', refs
  );
end;
$$;

--
-- Name: assurance_reference_snapshot_without_progress_rag_rule(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_reference_snapshot_without_progress_rag_rule(p_project_id uuid, p_review_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare refs jsonb; prior jsonb; reference_values jsonb; reference_versions jsonb;
begin
  refs := public.assurance_reference_snapshot_without_prior_risk_snapshot(p_project_id, p_review_id);
  prior := public.assurance_prior_risk_snapshot(p_project_id, p_review_id);
  reference_values := coalesce(refs->'references', '{}'::jsonb) ||
    jsonb_build_object('prior_risk_snapshot', prior);
  reference_versions := coalesce(refs->'versions', '{}'::jsonb) || jsonb_build_object(
    'prior_risk_review_id', prior->'review'->'id',
    'prior_risk_fingerprint', prior->'fingerprint');
  return refs || jsonb_build_object(
    'fingerprint', encode(sha256(convert_to(jsonb_build_array(refs->>'fingerprint', prior->>'fingerprint')::text, 'UTF8')), 'hex'),
    'versions', reference_versions, 'references', reference_values,
    'prior_risk_snapshot', prior);
end;
$$;

--
-- Name: assurance_report_operation(uuid, uuid, text, uuid, uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_report_operation(p_project_id uuid, p_review_id uuid, p_operation text, p_preview_id uuid DEFAULT NULL::uuid, p_attempt_id uuid DEFAULT NULL::uuid, p_payload jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare r public.assurance_reviews; preview public.report_previews; attempt text; result_id uuid;
  report_fingerprint text; snapshot jsonb; derived_counts jsonb; auto_snapshot jsonb;
begin
  if p_operation = 'create_automatic' then
    if p_review_id is not null
      then raise exception 'An automatic report is not part of an assurance review.'; end if;
    if public.current_app_user_id() is null or not exists (
      select 1 from public.project_members where project_id = p_project_id
        and user_id = public.current_app_user_id() and role in ('admin', 'pmc_consultant', 'project_manager')
    ) then raise exception 'Your project role cannot manage reports.'; end if;
    perform 1 from public.projects where id = p_project_id for update;
    if not found then raise exception 'Project was not found.'; end if;
    if jsonb_typeof(p_payload->'sections') is distinct from 'object'
      or coalesce(p_payload->>'audience','') = '' or coalesce(p_payload->>'detail_level','') = ''
      or p_payload->>'snapshot_cutoff' is null
      then raise exception 'A report needs an audience, a detail level and its section content.'; end if;
    auto_snapshot := public.assurance_automatic_report_snapshot(
      p_project_id, (p_payload->>'snapshot_cutoff')::date);
    -- A draft may only pin a publication that still describes its evidence.
    -- Invalidation marks that publication stale before any later supersession,
    -- so a stale identity is refused even though the row still exists.
    if auto_snapshot->>'assessmentStatus' not in ('partial', 'complete')
      then raise exception 'The assessment snapshot is stale. Re-run the assessment before generating a report.'; end if;
    -- The caller may echo the identity it rendered from, but never choose it.
    if p_payload->>'snapshot_version' is not null
      and p_payload->>'snapshot_version' is distinct from auto_snapshot->>'snapshotVersion'
      then raise exception 'The report snapshot is not the published automatic assessment for this cut-off.'; end if;
    derived_counts := auto_snapshot->'counts';
    if p_payload->'counts' is not null and p_payload->'counts' is distinct from derived_counts
      then raise exception 'Report counts do not match the published assessment snapshot.'; end if;
    insert into public.report_previews(project_id,created_by,assurance_review_id,report_type,reporting_period,
      audience,detail_level,original_sections,included_evidence_counts,provenance,review_state,
      snapshot_id,snapshot_cutoff,snapshot_version,snapshot_manifest)
    values(p_project_id,public.current_app_user_id(),null,'assurance_report',auto_snapshot->>'cutoffLabel',
      p_payload->>'audience',p_payload->>'detail_level',p_payload->'sections',derived_counts,
      auto_snapshot->'sources' || jsonb_build_array(jsonb_build_object(
        'label','Automatic assessment snapshot',
        'source',auto_snapshot->'sources'->0->>'source')),
      'draft_ai_generated',
      auto_snapshot->>'snapshotId',
      (auto_snapshot->>'snapshotCutoff')::date,
      auto_snapshot->>'snapshotVersion',
      auto_snapshot || jsonb_build_object('audience',p_payload->>'audience',
        'detailLevel',p_payload->>'detail_level'))
    returning id into result_id;
    return jsonb_build_object('id',result_id);
  end if;

  -- An automatic draft has no assurance review. Its lifecycle lives in
  -- automatic_report_operation; create_automatic above is the only operation
  -- this RPC accepts with a null review.
  if p_review_id is null then
    raise exception 'Automatic reports are approved and exported through automatic_report_operation.';
  end if;

  r := public.lock_assurance_review(p_project_id,p_review_id);
  if public.assurance_analysis_is_current(p_project_id,p_review_id) is distinct from true
    then raise exception 'Run a successful analysis of the current evidence before using this report.'; end if;
  attempt := r.analysis_metadata->'last_success'->>'id';
  if p_attempt_id is not null and p_attempt_id::text <> attempt
    then raise exception 'The report analysis has changed. Generate a current report.'; end if;
  if p_preview_id is not null then
    select * into preview from public.report_previews where id = p_preview_id
      and project_id = p_project_id and assurance_review_id = p_review_id for update;
    if not found or not (preview.provenance @> jsonb_build_array(
      jsonb_build_object('label','Analysis attempt','source',attempt)))
      then raise exception 'This report is not associated with the current successful analysis.'; end if;
    report_fingerprint := encode(sha256(convert_to(jsonb_build_array(preview.original_sections,
      preview.edited_sections,preview.review_state)::text,'UTF8')),'hex');
  end if;
  if p_operation in ('context','create') then
    snapshot := public.assurance_report_snapshot(p_project_id,p_review_id,attempt);
    if snapshot is null then raise exception 'Assurance review was not found in this project.'; end if;
  end if;
  if p_operation = 'context' then
    return jsonb_build_object('attempt_id',attempt,'review',to_jsonb(r),'snapshot',snapshot,
      'findings',(select jsonb_agg(to_jsonb(f) order by domain) from public.assurance_findings f
        where review_id = p_review_id and project_id = p_project_id),
      'actions',coalesce((select jsonb_agg(to_jsonb(a) order by priority desc) from public.assurance_actions a
        where review_id = p_review_id and project_id = p_project_id),'[]'::jsonb),
      'evidence_count',(select count(*) from public.assurance_review_documents
        where review_id = p_review_id and project_id = p_project_id));
  elsif p_operation = 'create' then
    if p_attempt_id is null then raise exception 'An analysis association is required.'; end if;
    if jsonb_typeof(p_payload->'sections') is distinct from 'object'
      or coalesce(p_payload->>'audience','') = '' or coalesce(p_payload->>'detail_level','') = ''
      then raise exception 'A report needs an audience, a detail level and its section content.'; end if;
    if p_payload->>'snapshot_id' is not null and p_payload->>'snapshot_id' is distinct from attempt
      then raise exception 'The report snapshot is not the published analysis of this review.'; end if;
    if p_payload->>'snapshot_version' is not null and p_payload->>'snapshot_version' is distinct from attempt
      then raise exception 'The report snapshot is not the published analysis of this review.'; end if;
    if p_payload->>'snapshot_cutoff' is not null
      and (p_payload->>'snapshot_cutoff')::date is distinct from (snapshot->>'snapshotCutoff')::date
      then raise exception 'The report cut-off is not the published cut-off of this review.'; end if;
    derived_counts := snapshot->'counts';
    if p_payload->'counts' is not null and p_payload->'counts' is distinct from derived_counts
      then raise exception 'Report counts do not match the published assessment snapshot.'; end if;
    insert into public.report_previews(project_id,created_by,assurance_review_id,report_type,reporting_period,
      audience,detail_level,original_sections,included_evidence_counts,provenance,review_state,
      snapshot_id,snapshot_cutoff,snapshot_version,snapshot_manifest)
    values(p_project_id,public.current_app_user_id(),p_review_id,'assurance_report',snapshot->>'cutoffLabel',
      p_payload->>'audience',p_payload->>'detail_level',p_payload->'sections',derived_counts,
      snapshot->'sources' || jsonb_build_array(jsonb_build_object('label','Analysis attempt','source',attempt)),
      'draft_ai_generated',attempt,(snapshot->>'snapshotCutoff')::date,attempt,
      snapshot || jsonb_build_object('audience',p_payload->>'audience','detailLevel',p_payload->>'detail_level'))
    returning id into result_id;
    update public.assurance_reviews set status = 'report_draft', current_step = 'report', updated_at = clock_timestamp()
      where id = p_review_id and project_id = p_project_id;
    return jsonb_build_object('id',result_id);
  elsif p_operation = 'approve' and p_preview_id is not null then
    update public.report_previews set review_state = 'reviewed', updated_at = clock_timestamp() where id = p_preview_id;
    update public.assurance_reviews set status = 'approved', current_step = 'report', reviewed_by = public.current_app_user_id(),
      approved_at = clock_timestamp(), updated_at = clock_timestamp() where id = p_review_id and project_id = p_project_id;
    insert into public.audit_events(project_id,actor_id,event_type,entity_type,entity_id,before_state,after_state)
      values(p_project_id,public.current_app_user_id(),'report_reviewed','report_preview',p_preview_id,to_jsonb(preview),
        jsonb_build_object('review_state','reviewed','analysis_attempt_id',attempt));
    return jsonb_build_object('id',p_preview_id);
  elsif p_operation in ('export_check','export_finish') and p_preview_id is not null then
    if preview.review_state not in ('reviewed','exported') then raise exception 'Approve the report before exporting PDF or DOCX.'; end if;
    if p_operation = 'export_check' then
      return jsonb_build_object('attempt_id',attempt,'preview',to_jsonb(preview),'report_fingerprint',report_fingerprint);
    end if;
    if p_payload->>'report_fingerprint' is distinct from report_fingerprint
      then raise exception 'Report content or approval changed during file creation. Retry the export.'; end if;
    if p_payload->>'format' not in ('pdf','docx') or p_payload->>'storage_path' is null
      or split_part(p_payload->>'storage_path','/',1) <> p_project_id::text
      then raise exception 'Invalid report export.'; end if;
    insert into public.report_exports(project_id,report_preview_id,exported_by,export_format,storage_path,file_name,file_size,status)
      values(p_project_id,p_preview_id,public.current_app_user_id(),(p_payload->>'format')::public.report_export_format,
        p_payload->>'storage_path',p_payload->>'file_name',(p_payload->>'file_size')::bigint,'exported');
    update public.report_previews set review_state = 'exported', updated_at = clock_timestamp() where id = p_preview_id;
    insert into public.audit_events(project_id,actor_id,event_type,entity_type,entity_id,before_state,after_state)
      values(p_project_id,public.current_app_user_id(),'report_exported','report_preview',p_preview_id,to_jsonb(preview),p_payload);
    return jsonb_build_object('id',p_preview_id);
  end if;
  raise exception 'Invalid report operation.';
end;
$$;

--
-- Name: assurance_report_snapshot(uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_report_snapshot(p_project_id uuid, p_review_id uuid, p_attempt_id text) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  with review as (
    select r.reporting_period,
      case when r.cutoff_precision = 'month'
           then (date_trunc('month', r.reporting_period::timestamp) + interval '1 month - 1 day')::date
           else r.reporting_period end as cutoff
    from public.assurance_reviews r
    where r.id = p_review_id and r.project_id = p_project_id
  ), evidence as (
    select count(*) as doc_count,
      coalesce(jsonb_agg(jsonb_build_object(
        'label', 'Evidence document',
        'source', 'documents:' || d.id::text,
        'documentId', d.id,
        'documentName', d.file_name,
        'evidenceRole', l.evidence_role,
        'contentHash', d.content_hash,
        'parserVersion', d.assurance_observation_parser_version,
        'contractVersion', d.assurance_observation_contract_version
      ) order by l.evidence_role, d.id), '[]'::jsonb) as sources
    from public.assurance_review_documents l
    join public.documents d on d.id = l.document_id and d.project_id = l.project_id
    where l.review_id = p_review_id and l.project_id = p_project_id
  ), assessed as (
    select coalesce(jsonb_agg(jsonb_build_object(
        'domain', f.domain, 'condition', f.condition, 'headline', f.headline,
        'explanation', f.explanation, 'confirmationState', f.confirmation_state
      ) order by f.domain), '[]'::jsonb) as assessed_rows
    from public.assurance_findings f
    where f.review_id = p_review_id and f.project_id = p_project_id
      and f.condition <> 'more_evidence_required'
  ), missing as (
    select coalesce(jsonb_agg(jsonb_build_object('domain', f.domain, 'reason', f.headline)
      order by f.domain), '[]'::jsonb) as gap_rows
    from public.assurance_findings f
    where f.review_id = p_review_id and f.project_id = p_project_id
      and f.condition = 'more_evidence_required'
  ), acts as (
    select coalesce(jsonb_agg(jsonb_build_object('title', a.title, 'ownerName', a.owner_name,
      'dueDate', a.due_date, 'status', a.status) order by a.priority desc), '[]'::jsonb) as action_rows
    from public.assurance_actions a
    where a.review_id = p_review_id and a.project_id = p_project_id
  ), counts as (
    select jsonb_build_object(
      'snapshot_documents', e.doc_count,
      'assessed_domains', jsonb_array_length(a.assessed_rows),
      'evidence_gaps', jsonb_array_length(m.gap_rows),
      'critical_conditions', (select count(*) from public.assurance_findings f
        where f.review_id = p_review_id and f.project_id = p_project_id and f.condition = 'critical'),
      'actions', jsonb_array_length(x.action_rows),
      'confirmed_findings', (select count(*) from public.assurance_findings f
        where f.review_id = p_review_id and f.project_id = p_project_id
          and f.condition <> 'more_evidence_required' and f.confirmation_state = 'user_confirmed')
    ) as derived
    from evidence e, assessed a, missing m, acts x
  )
  select jsonb_build_object(
    'snapshotId', p_attempt_id,
    'snapshotVersion', p_attempt_id,
    'snapshotCutoff', r.cutoff,
    'cutoffLabel', to_char(r.cutoff, 'FMMonth YYYY'),
    'reviewId', p_review_id,
    'evidenceCount', e.doc_count,
    'values', a.assessed_rows,
    'gaps', m.gap_rows,
    'actions', x.action_rows,
    'sources', jsonb_build_array(jsonb_build_object(
      'label', 'Assessment snapshot',
      'source', 'assurance_reviews:' || p_review_id::text || '#' || p_attempt_id)) || e.sources,
    'counts', c.derived)
  from review r, evidence e, assessed a, missing m, acts x, counts c;
$$;

--
-- Name: assurance_source_snapshot(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_source_snapshot(p_project_id uuid, p_review_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare source_snapshot jsonb; decision_snapshot jsonb;
begin
  source_snapshot := public.assurance_source_snapshot_without_observation_decisions(p_project_id, p_review_id);
  decision_snapshot := public.assurance_observation_decisions_snapshot(p_project_id, p_review_id);
  return source_snapshot || jsonb_build_object(
    'fingerprint', encode(sha256(convert_to(jsonb_build_array(
      source_snapshot->>'fingerprint', decision_snapshot->>'fingerprint'
    )::text, 'UTF8')), 'hex'),
    'observation_decisions', decision_snapshot->'decisions'
  );
end;
$$;

--
-- Name: assurance_source_snapshot_without_observation_decisions(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_source_snapshot_without_observation_decisions(p_project_id uuid, p_review_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare sources jsonb; baseline uuid[]; current_ids uuid[];
begin
  if exists (
    select 1 from public.assurance_review_documents l
    left join public.documents d on d.id = l.document_id and d.project_id = p_project_id
    where l.review_id = p_review_id and (l.project_id <> p_project_id or d.id is null
      or d.processing_status not in ('completed', 'needs_review'))
  ) then raise exception 'Selected evidence is unavailable or not fully processed.'; end if;

  select array_agg(document_id order by document_id) filter (where evidence_role = 'baseline'),
    array_agg(document_id order by document_id) filter (where evidence_role = 'current')
    into baseline, current_ids from public.assurance_review_documents
    where review_id = p_review_id and project_id = p_project_id;
  if coalesce(cardinality(baseline), 0) = 0 or coalesce(cardinality(current_ids), 0) = 0
    then raise exception 'Select processed baseline and current evidence first.'; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'document_id', d.id, 'role', l.evidence_role, 'processing_status', d.processing_status,
    'title', d.title, 'file_name', d.file_name,
    'source_version', jsonb_build_object(
      'content_hash', d.content_hash,
      'parser_version', d.assurance_observation_parser_version,
      'contract_version', d.assurance_observation_contract_version
    ),
    'source', jsonb_build_object(
      'file_size', d.file_size, 'mime_type', d.mime_type,
      'storage_bucket', d.storage_bucket, 'storage_path', d.storage_path,
      'document_type', d.document_type, 'document_date', d.document_date,
      'confirmed_document_type', d.confirmed_document_type,
      'confirmed_document_date', d.confirmed_document_date,
      'confirmed_evidence_role', d.confirmed_evidence_role,
      'confirmed_reporting_period', d.confirmed_reporting_period,
      'confirmed_workstream', d.confirmed_workstream
    ),
    'storage_object', (select to_jsonb(o) - array['last_accessed_at', 'owner', 'owner_id']
      from public.storage_objects o where o.bucket_id = d.storage_bucket and o.name = d.storage_path),
    'chunks_fingerprint', encode(sha256(convert_to(coalesce((
      select jsonb_agg(to_jsonb(c) - 'created_at' order by c.chunk_index, c.id)
      from public.document_chunks c where c.document_id = d.id and c.project_id = p_project_id
    ), '[]'::jsonb)::text, 'UTF8')), 'hex'),
    'cost_observations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id, 'project_id', o.project_id, 'document_id', o.document_id,
        'source_content_hash', o.source_content_hash, 'parser_version', o.parser_version,
        'contract_version', o.contract_version, 'measure', o.measure, 'source_value', o.source_value,
        'normalized_amount', o.normalized_amount, 'currency', o.currency,
        'scope_level', o.scope_level, 'scope_label', o.scope_label,
        'wbs_code', o.wbs_code, 'wbs_parent_code', o.wbs_parent_code,
        'wbs_name', o.wbs_name, 'scope_description', o.scope_description,
        'period_label', o.period_label, 'as_of_date', o.as_of_date,
        'status_label', o.status_label, 'evidence_chunk_index', o.evidence_chunk_index,
        'excerpt', o.excerpt, 'page_number', o.page_number, 'section_label', o.section_label,
        'provider', o.provider, 'model', o.model,
        'scope_source_id', o.scope_source_id, 'scope_provenance', o.scope_provenance,
        'source_location', o.source_location, 'observation_fingerprint', o.observation_fingerprint,
        'evidence_role', l.evidence_role
      ) order by o.measure, o.scope_label nulls first, o.evidence_chunk_index, o.id)
      from public.cost_observations o
      where o.project_id = p_project_id and o.document_id = d.id
        and o.source_content_hash = d.content_hash
        and o.parser_version = d.assurance_observation_parser_version
        and o.contract_version = d.assurance_observation_contract_version
    ), '[]'::jsonb),
    'assurance_observations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id, 'domain', o.domain, 'observation_type', o.observation_type,
        'observation', o.observation, 'evidence_chunk_index', o.evidence_chunk_index,
        'excerpt', o.excerpt, 'page_number', o.page_number,
        'section_label', o.section_label, 'source_location', o.source_location
      ) order by o.domain, o.observation_type, o.evidence_chunk_index, o.id)
      from public.assurance_observations o
      where o.project_id = p_project_id and o.document_id = d.id
        and o.source_content_hash = d.content_hash
        and o.parser_version = d.assurance_observation_parser_version
        and o.contract_version = d.assurance_observation_contract_version
    ), '[]'::jsonb),
    'assurance_observation_coverage', (
      select jsonb_agg(jsonb_build_object(
        'domain', domains.domain,
        'state', coalesce(c.state, 'unprocessed'),
        'total_groups', coalesce(c.total_groups, 0),
        'processed_groups', coalesce(c.processed_groups, 0),
        'reason', coalesce(c.reason, 'No validated observation coverage exists for this source version; re-run extraction.')
      ) order by domains.domain)
      from unnest(array['budget', 'schedule', 'progress', 'risk']::text[]) domains(domain)
      left join public.assurance_observation_coverage c
        on c.project_id = p_project_id and c.document_id = d.id
        and c.source_content_hash = d.content_hash
        and c.parser_version = d.assurance_observation_parser_version
        and c.contract_version = d.assurance_observation_contract_version
        and c.domain = domains.domain
    )
  ) order by d.id), '[]'::jsonb) into sources
  from public.assurance_review_documents l
  join public.documents d on d.id = l.document_id and d.project_id = p_project_id
  where l.review_id = p_review_id and l.project_id = p_project_id;

  if jsonb_array_length(sources) <> cardinality(baseline || current_ids) or exists (
    select 1 from jsonb_array_elements(sources) x
    where x->>'processing_status' not in ('completed', 'needs_review')
      or x->'storage_object' = 'null'::jsonb
  ) then raise exception 'Selected evidence changed while reading its source.'; end if;

  return jsonb_build_object(
    'fingerprint', encode(sha256(convert_to(sources::text, 'UTF8')), 'hex'),
    'baseline_ids', to_jsonb(baseline), 'current_ids', to_jsonb(current_ids),
    'sources', sources
  );
end;
$$;

--
-- Name: assurance_source_snapshot_without_progress_decisions(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assurance_source_snapshot_without_progress_decisions(p_project_id uuid, p_review_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare sources jsonb; baseline uuid[]; current_ids uuid[];
begin
  perform d.id from public.documents d join public.assurance_review_documents l on l.document_id = d.id
    where l.review_id = p_review_id and l.project_id = p_project_id and d.project_id = p_project_id
    order by d.id for update of d;
  perform c.id from public.document_chunks c join public.assurance_review_documents l on l.document_id = c.document_id
    where l.review_id = p_review_id and l.project_id = p_project_id and c.project_id = p_project_id
    order by c.id for share of c;
  perform o.id from public.cost_observations o join public.assurance_review_documents l on l.document_id = o.document_id
    where l.review_id = p_review_id and l.project_id = p_project_id and o.project_id = p_project_id
    order by o.id for share of o;
  perform o.id from public.assurance_observations o join public.assurance_review_documents l on l.document_id = o.document_id
    where l.review_id = p_review_id and l.project_id = p_project_id and o.project_id = p_project_id
    order by o.id for share of o;
  perform c.id from public.assurance_observation_coverage c join public.assurance_review_documents l on l.document_id = c.document_id
    where l.review_id = p_review_id and l.project_id = p_project_id and c.project_id = p_project_id
    order by c.id for share of c;
  perform o.id from public.storage_objects o join public.documents d on d.storage_bucket = o.bucket_id and d.storage_path = o.name
    join public.assurance_review_documents l on l.document_id = d.id
    where l.review_id = p_review_id and l.project_id = p_project_id and d.project_id = p_project_id
    order by o.id for share of o;

  if exists (
    select 1 from public.assurance_review_documents l
    left join public.documents d on d.id = l.document_id and d.project_id = p_project_id
    where l.review_id = p_review_id and (l.project_id <> p_project_id or d.id is null
      or d.processing_status not in ('completed', 'needs_review'))
  ) then raise exception 'Selected evidence is unavailable or not fully processed.'; end if;

  select array_agg(document_id order by document_id) filter (where evidence_role = 'baseline'),
    array_agg(document_id order by document_id) filter (where evidence_role = 'current')
    into baseline, current_ids from public.assurance_review_documents
    where review_id = p_review_id and project_id = p_project_id;
  if coalesce(cardinality(baseline), 0) = 0 or coalesce(cardinality(current_ids), 0) = 0
    then raise exception 'Select processed baseline and current evidence first.'; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'document_id', d.id,
    'role', l.evidence_role,
    'processing_status', d.processing_status,
    'title', d.title,
    'file_name', d.file_name,
    'source_version', jsonb_build_object(
      'content_hash', d.content_hash,
      'parser_version', d.assurance_observation_parser_version,
      'contract_version', d.assurance_observation_contract_version
    ),
    'source', jsonb_build_object(
      'file_size', d.file_size, 'mime_type', d.mime_type,
      'storage_bucket', d.storage_bucket, 'storage_path', d.storage_path,
      'document_type', d.document_type, 'document_date', d.document_date,
      'confirmed_document_type', d.confirmed_document_type,
      'confirmed_document_date', d.confirmed_document_date,
      'confirmed_evidence_role', d.confirmed_evidence_role,
      'confirmed_reporting_period', d.confirmed_reporting_period,
      'confirmed_workstream', d.confirmed_workstream
    ),
    'storage_object', (select to_jsonb(o) - array['last_accessed_at', 'owner', 'owner_id']
      from public.storage_objects o where o.bucket_id = d.storage_bucket and o.name = d.storage_path),
    'chunks_fingerprint', encode(sha256(convert_to(coalesce((
      select jsonb_agg(to_jsonb(c) - 'created_at' order by c.chunk_index, c.id)
      from public.document_chunks c where c.document_id = d.id and c.project_id = p_project_id
    ), '[]'::jsonb)::text, 'UTF8')), 'hex'),
    'cost_observations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id, 'project_id', o.project_id, 'document_id', o.document_id,
        'measure', o.measure, 'source_value', o.source_value,
        'normalized_amount', o.normalized_amount, 'currency', o.currency,
        'scope_level', o.scope_level, 'scope_label', o.scope_label,
        'wbs_code', o.wbs_code, 'wbs_parent_code', o.wbs_parent_code,
        'wbs_name', o.wbs_name, 'scope_description', o.scope_description,
        'period_label', o.period_label, 'as_of_date', o.as_of_date,
        'status_label', o.status_label, 'evidence_chunk_index', o.evidence_chunk_index,
        'excerpt', o.excerpt, 'page_number', o.page_number, 'section_label', o.section_label,
        'source_location', o.source_location, 'evidence_role', l.evidence_role
      ) order by o.measure, o.scope_label nulls first, o.evidence_chunk_index, o.id)
      from public.cost_observations o
      where o.project_id = p_project_id and o.document_id = d.id
        and o.source_content_hash = d.content_hash
        and o.parser_version = d.assurance_observation_parser_version
        and o.contract_version = d.assurance_observation_contract_version
    ), '[]'::jsonb),
    'assurance_observations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id, 'domain', o.domain, 'observation_type', o.observation_type,
        'observation', o.observation, 'evidence_chunk_index', o.evidence_chunk_index,
        'excerpt', o.excerpt, 'page_number', o.page_number,
        'section_label', o.section_label, 'source_location', o.source_location
      ) order by o.domain, o.observation_type, o.evidence_chunk_index, o.id)
      from public.assurance_observations o
      where o.project_id = p_project_id and o.document_id = d.id
        and o.source_content_hash = d.content_hash
        and o.parser_version = d.assurance_observation_parser_version
        and o.contract_version = d.assurance_observation_contract_version
    ), '[]'::jsonb),
    'assurance_observation_coverage', (
      select jsonb_agg(jsonb_build_object(
        'domain', domains.domain,
        'state', coalesce(c.state, 'unprocessed'),
        'total_groups', coalesce(c.total_groups, 0),
        'processed_groups', coalesce(c.processed_groups, 0),
        'reason', coalesce(c.reason, 'No validated observation coverage exists for this source version; re-run extraction.')
      ) order by domains.domain)
      from unnest(array['budget', 'schedule', 'progress', 'risk']::text[]) domains(domain)
      left join public.assurance_observation_coverage c
        on c.project_id = p_project_id and c.document_id = d.id
        and c.source_content_hash = d.content_hash
        and c.parser_version = d.assurance_observation_parser_version
        and c.contract_version = d.assurance_observation_contract_version
        and c.domain = domains.domain
    )
  ) order by d.id), '[]'::jsonb) into sources
  from public.assurance_review_documents l
  join public.documents d on d.id = l.document_id and d.project_id = p_project_id
  where l.review_id = p_review_id and l.project_id = p_project_id;

  if jsonb_array_length(sources) <> cardinality(baseline || current_ids) or exists (
    select 1 from jsonb_array_elements(sources) x
    where x->>'processing_status' not in ('completed', 'needs_review')
      or x->'storage_object' = 'null'::jsonb
  ) then raise exception 'Selected evidence changed while reading its source.'; end if;

  return jsonb_build_object(
    'fingerprint', encode(sha256(convert_to(sources::text, 'UTF8')), 'hex'),
    'baseline_ids', to_jsonb(baseline), 'current_ids', to_jsonb(current_ids),
    'sources', sources
  );
end;
$$;

--
-- Name: automatic_report_operation(uuid, uuid, text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.automatic_report_operation(p_project_id uuid, p_preview_id uuid, p_operation text, p_payload jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  preview public.report_previews;
  pinned public.assurance_assessment_snapshots%rowtype;
  live public.assurance_assessment_snapshots%rowtype;
  fingerprint text;
begin
  if public.current_app_user_id() is null or not exists (
    select 1 from public.project_members where project_id = p_project_id
      and user_id = public.current_app_user_id() and role in ('admin', 'pmc_consultant', 'project_manager')
  ) then raise exception 'Your project role cannot manage reports.'; end if;

  select * into preview from public.report_previews
  where id = p_preview_id and project_id = p_project_id
    and assurance_review_id is null
  for update;
  if not found then raise exception 'No pinned automatic report draft was found.'; end if;

  if preview.snapshot_id is null
    or preview.snapshot_version is distinct from preview.snapshot_id
    or preview.snapshot_id !~ '^assessment:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  then raise exception 'This report is not pinned to an automatic assessment snapshot.'; end if;

  select * into pinned from public.assurance_assessment_snapshots s
  where s.id = substring(preview.snapshot_id from 12)::uuid
    and s.project_id = p_project_id
    and s.cutoff = preview.snapshot_cutoff;
  if not found
  then raise exception 'This report is not pinned to the published assessment for its cut-off.'; end if;
  if pinned.status not in ('partial', 'complete')
  then raise exception 'The report snapshot is stale: its assessment was invalidated. Generate the report again.'; end if;

  -- The evidence fence. FOR SHARE makes a concurrent invalidation (which marks
  -- the live publication stale) wait, so approval or export cannot commit
  -- against evidence that was retired after this check.
  select * into live from public.assurance_assessment_snapshots s
  where s.project_id = p_project_id and s.cutoff = preview.snapshot_cutoff
    and s.superseded_at is null
  for share;
  if not found
    or live.status not in ('partial', 'complete')
    or live.fingerprint is distinct from pinned.fingerprint
    or live.reference_fingerprint is distinct from pinned.reference_fingerprint
  then raise exception 'The report snapshot is stale: the assessment evidence changed. Generate the report again.'; end if;

  if p_operation = 'approve' then
    if preview.review_state not in ('draft_ai_generated', 'user_edited') then
      raise exception 'Only a draft can be approved.';
    end if;
    update public.report_previews set review_state = 'reviewed', updated_at = clock_timestamp()
      where id = p_preview_id;
    insert into public.audit_events(project_id, actor_id, event_type, entity_type, entity_id, before_state, after_state)
    values (p_project_id, public.current_app_user_id(), 'report_reviewed', 'report_preview', p_preview_id, to_jsonb(preview),
      jsonb_build_object('review_state', 'reviewed', 'assessment_snapshot_id', preview.snapshot_id));
  elsif p_operation in ('export_check', 'export_finish') then
    if preview.review_state not in ('reviewed', 'exported') then
      raise exception 'Approve the report before exporting PDF or DOCX.';
    end if;
    fingerprint := encode(sha256(convert_to(jsonb_build_array(preview.snapshot_id, preview.original_sections,
      preview.edited_sections, preview.review_state, extract(epoch from preview.updated_at))::text, 'UTF8')), 'hex');
    if p_operation = 'export_check' then
      return jsonb_build_object('preview', to_jsonb(preview) - 'snapshot_manifest', 'report_fingerprint', fingerprint);
    end if;
    if p_payload->>'report_fingerprint' is distinct from fingerprint then
      raise exception 'Report content or approval changed during file creation. Retry the export.';
    end if;
    if coalesce(p_payload->>'format', '') not in ('pdf', 'docx')
      or p_payload->>'file_name' is null
      or p_payload->>'file_name' not like p_preview_id::text || '-%.' || (p_payload->>'format')
      or p_payload->>'storage_path' is distinct from p_project_id::text || '/' || (p_payload->>'file_name')
      or not exists (select 1 from public.storage_objects where bucket_id = 'project-reports'
        and name = p_payload->>'storage_path') then
      raise exception 'Invalid report export.';
    end if;
    insert into public.report_exports(project_id, report_preview_id, exported_by, export_format, storage_path, file_name, file_size)
    values (p_project_id, p_preview_id, public.current_app_user_id(), (p_payload->>'format')::public.report_export_format,
      p_payload->>'storage_path', p_payload->>'file_name', (p_payload->>'file_size')::bigint);
    update public.report_previews set review_state = 'exported', updated_at = clock_timestamp()
      where id = p_preview_id;
    insert into public.audit_events(project_id, actor_id, event_type, entity_type, entity_id, before_state, after_state)
    values (p_project_id, public.current_app_user_id(), 'report_exported', 'report_preview', p_preview_id, to_jsonb(preview), p_payload);
  else
    raise exception 'Invalid report operation.';
  end if;
  return jsonb_build_object('id', p_preview_id);
end;
$_$;

--
-- Name: can_upload_project_evidence(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.can_upload_project_evidence(check_project_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select exists (
    select 1
    from public.project_members
    where project_id = check_project_id
      and user_id = public.current_app_user_id()
      and role in ('admin', 'pmc_consultant', 'pmo_reviewer', 'project_manager')
  );
$$;

--
-- Name: claim_archive_import(uuid, uuid, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_archive_import(p_project_id uuid, p_submission_id uuid, p_storage_path text, p_fingerprint text, p_retry_member_identity text DEFAULT NULL::text) RETURNS TABLE(attempt_token uuid, manifest jsonb)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_submission public.document_upload_submissions%rowtype;
  v_manifest jsonb;
  v_status text;
  v_claimed_at timestamptz;
  v_token uuid := gen_random_uuid();
  v_allowed boolean;
begin
  if public.current_app_user_id() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to upload evidence for this project.';
  end if;
  if p_submission_id is null or p_storage_path is null or p_fingerprint is null then
    raise exception 'Submission, storage path, and fingerprint are required.';
  end if;

  select * into v_submission
  from public.document_upload_submissions
  where id = p_submission_id
    and project_id = p_project_id
    and created_by = public.current_app_user_id()
  for update;

  if not found then
    raise exception 'Evidence submission was not found in this project.';
  end if;
  if v_submission.archive_storage_path is distinct from p_storage_path then
    raise exception 'This archive upload attempt is no longer current.';
  end if;

  v_manifest := case
    when jsonb_typeof(v_submission.archive_manifest) = 'object' then v_submission.archive_manifest
    else null
  end;
  if v_manifest is null then
    v_manifest := jsonb_build_object(
      'fingerprint', p_fingerprint,
      'members', '[]'::jsonb,
      'cleanupPaths', '[]'::jsonb
    );
  elsif (v_manifest->>'fingerprint') is null then
    v_manifest := v_manifest || jsonb_build_object('fingerprint', p_fingerprint);
  elsif (v_manifest->>'fingerprint') <> p_fingerprint then
    raise exception 'This archive changed after it was prepared. Start the archive again.';
  end if;

  if p_retry_member_identity is not null and not exists (
    select 1
    from jsonb_array_elements(coalesce(v_manifest->'members', '[]'::jsonb)) as member
    where member->>'identity' = p_retry_member_identity
      and member->>'status' = 'failed'
  ) then
    raise exception 'This archive member is not available for retry.';
  end if;

  v_status := coalesce(v_manifest->>'status', 'uploading');
  v_claimed_at := nullif(v_manifest->>'claimStartedAt', '')::timestamptz;
  v_allowed := v_status in ('uploading', 'upload_failed', 'retry_required')
    or (v_status in ('processing', 'cleanup_pending')
      and (v_claimed_at is null or v_claimed_at < now() - interval '15 minutes'));
  if not v_allowed then
    raise exception 'Archive import is already in progress for this submission. Refresh and retry.';
  end if;

  v_manifest := v_manifest || jsonb_build_object(
    'status', 'processing',
    'attemptToken', v_token,
    'claimStartedAt', now()
  );

  update public.document_upload_submissions
  set archive_manifest = v_manifest
  where id = p_submission_id;

  return query select v_token, v_manifest;
end;
$$;

--
-- Name: claim_assurance_analysis(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_assurance_analysis(p_project_id uuid, p_review_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare r public.assurance_reviews; s jsonb; refs jsonb; attempt jsonb;
begin
  r := public.lock_assurance_review(p_project_id, p_review_id);
  if r.analysis_metadata->'latest_attempt'->>'outcome' = 'analyzing'
    and coalesce((r.analysis_metadata->'latest_attempt'->>'lease_until')::timestamptz, 'infinity') > clock_timestamp()
    then raise exception 'Analysis is already running for this review.'; end if;
  s := public.assurance_source_snapshot(p_project_id, p_review_id);
  refs := public.assurance_reference_snapshot(p_project_id, p_review_id);
  attempt := jsonb_build_object('id', gen_random_uuid(), 'outcome', 'analyzing',
    'started_at', clock_timestamp(), 'lease_until', clock_timestamp() + interval '15 minutes',
    'fingerprint', s->>'fingerprint', 'reference_fingerprint', refs->>'fingerprint',
    'reference_versions', refs->'versions');
  update public.assurance_reviews set status = 'analyzing', current_step = 'analysis', analysis_error = null,
    analysis_metadata = analysis_metadata || jsonb_build_object('latest_attempt', attempt,
      'selection_fingerprint', s->>'fingerprint',
      'selection_reference_fingerprint', refs->>'fingerprint',
      'selection_reference_versions', refs->'versions'), updated_at = clock_timestamp()
    where id = p_review_id and project_id = p_project_id;
  return s || jsonb_build_object('attempt_id', attempt->>'id',
    'reference_fingerprint', refs->>'fingerprint', 'reference_versions', refs->'versions',
    'progress_rag_rule', refs->'progress_rag_rule',
    'risk_mappings', refs->'risk_mappings',
    'prior_risk_snapshot', refs->'prior_risk_snapshot');
end;
$$;

--
-- Name: claim_document_job(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_document_job(p_job_id uuid) RETURNS SETOF public.ai_jobs
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  claimed_job public.ai_jobs%rowtype;
  document_status public.document_processing_status;
  slots integer;
begin
  if p_job_id is null then
    return;
  end if;

  perform pg_advisory_xact_lock(hashtext('parse_document_claim_capacity'));

  select greatest(0, 2 - count(*))::integer into slots
  from public.ai_jobs where job_type = 'parse_document' and status = 'processing';

  if slots < 1 then
    return;
  end if;

  select * into claimed_job
  from public.ai_jobs
  where id = p_job_id
    and job_type = 'parse_document'
    and status = 'queued'
    and available_at <= now()
  for update skip locked;

  if not found then
    return;
  end if;

  select processing_status into document_status
  from public.documents
  where id = claimed_job.document_id
  for update;

  if document_status is distinct from 'queued' then
    return;
  end if;

  perform public.discard_document_job_results(claimed_job.id);

  update public.ai_jobs
  set
    status = 'processing',
    attempt_count = attempt_count + 1,
    claim_token = gen_random_uuid(),
    claimed_at = now(),
    lease_expires_at = now() + interval '30 minutes',
    error_code = null,
    error_message = null,
    completed_at = null,
    updated_at = now(),
    metadata = metadata || jsonb_build_object(
      'claimed_by', 'n8n',
      'claim_issued_at', now(),
      'attempt_count', attempt_count + 1
    )
  where id = claimed_job.id
  returning * into claimed_job;

  update public.documents
  set
    processing_status = 'processing',
    processing_error = null,
    updated_at = now()
  where id = claimed_job.document_id;

  return query select claimed_job.*;
end;
$$;

--
-- Name: claim_next_assurance_assessment_job(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_next_assurance_assessment_job(p_worker text DEFAULT 'scheduler'::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  job public.assurance_assessment_jobs%rowtype;
  evidence jsonb;
  reference jsonb;
  prior jsonb;
  decisions jsonb;
  token uuid := gen_random_uuid();
  document_ids uuid[];
begin
  perform public.recover_expired_assurance_assessment_jobs();
  -- A single claim lock is deliberate: assessment volume is one run per project
  -- per cut-off, and a global lock is the smallest correct admission control.
  perform pg_advisory_xact_lock(hashtext('assurance_assessment_claim'));

  select * into job
  from public.assurance_assessment_jobs candidate
  where candidate.status = 'queued'
    and candidate.available_at <= now()
    -- Project isolation: never two concurrent assessments of one project, so a
    -- project's previous cut-off is always complete before the next one runs.
    and not exists (
      select 1 from public.assurance_assessment_jobs active
      where active.project_id = candidate.project_id and active.status = 'processing'
    )
  order by candidate.available_at, candidate.created_at, candidate.id
  limit 1
  for update skip locked;

  if not found then
    return null;
  end if;

  evidence := public.assurance_assessment_evidence(job.project_id, job.cutoff);
  reference := public.assurance_assessment_reference(job.project_id, job.cutoff);
  prior := public.assurance_assessment_prior_risk(job.project_id, job.cutoff);
  select coalesce(array_agg(distinct (value->>'document_id')::uuid), '{}'::uuid[])
  into document_ids
  from jsonb_array_elements(evidence->'sources') as evidence_source(value);
  decisions := public.assurance_assessment_decisions(job.project_id, document_ids);

  update public.assurance_assessment_jobs
  set status = 'processing',
      attempt_count = attempt_count + 1,
      claim_token = token,
      claimed_at = now(),
      lease_expires_at = now() + interval '10 minutes',
      last_attempted_at = now(),
      claimed_fingerprint = evidence->>'fingerprint',
      claimed_reference_fingerprint = reference->>'fingerprint',
      updated_at = now()
  where id = job.id
  returning * into job;

  return jsonb_build_object(
    'job_id', job.id,
    'claim_token', token,
    'generation', job.generation,
    'project_id', job.project_id,
    'cutoff', job.cutoff,
    'fingerprint', evidence->>'fingerprint',
    'sources', evidence->'sources',
    'evidence_gaps', evidence->'gaps',
    'observation_decisions', decisions,
    'reference_fingerprint', reference->>'fingerprint',
    'reference_versions', reference->'versions',
    'references', reference->'references',
    'progress_rag_rule', reference->'references'->'progress_rag_rule',
    'prior_risk_snapshot', prior
  );
end;
$$;

--
-- Name: claim_next_available_document_job(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_next_available_document_job() RETURNS SETOF public.ai_jobs
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  stale_job public.ai_jobs%rowtype;
  document_status public.document_processing_status;
  slots integer;
begin
  perform pg_advisory_xact_lock(hashtext('parse_document_claim_capacity'));

  for stale_job in
    select * from public.ai_jobs
    where job_type = 'parse_document' and status = 'processing'
      and coalesce(lease_expires_at, claimed_at + interval '30 minutes', created_at + interval '30 minutes') < now()
    for update skip locked
  loop
    select processing_status into document_status
    from public.documents
    where id = stale_job.document_id
    for update;

    if document_status in ('completed', 'needs_review') then
      update public.ai_jobs
      set status = 'completed', error_code = null, error_message = null,
          claim_token = null, claimed_at = null, lease_expires_at = null,
          completed_at = coalesce(completed_at, now()), updated_at = now()
      where id = stale_job.id;
    elsif document_status = 'failed' then
      update public.ai_jobs set status = 'failed', error_code = coalesce(error_code, 'document_already_failed'),
        error_message = coalesce(error_message, 'The document was already in a terminal failed state.'),
        claim_token = null, claimed_at = null, lease_expires_at = null,
        completed_at = coalesce(completed_at, now()), updated_at = now()
      where id = stale_job.id;
    elsif stale_job.attempt_count < stale_job.max_attempts then
      perform public.discard_document_job_results(stale_job.id);

      update public.ai_jobs set status = 'queued', error_code = 'worker_lease_expired',
        error_message = 'The previous processing attempt stopped before completion and was queued for retry.',
        claim_token = null, claimed_at = null, lease_expires_at = null, available_at = now(), updated_at = now()
      where id = stale_job.id;
      update public.documents set processing_status = 'queued',
        processing_error = 'The previous processing attempt stopped. Retrying automatically.', updated_at = now()
      where id = stale_job.document_id and processing_status = 'processing';
    else
      update public.ai_jobs set status = 'failed', error_code = 'retry_limit_exceeded',
        error_message = 'Document analysis failed after the maximum number of attempts.',
        claim_token = null, lease_expires_at = null, claimed_at = null, completed_at = now(), updated_at = now()
      where id = stale_job.id;
      update public.documents set processing_status = 'failed',
        processing_error = 'Document analysis failed after the maximum number of attempts.', updated_at = now()
      where id = stale_job.document_id and processing_status = 'processing';
    end if;
  end loop;

  select greatest(0, 2 - count(*))::integer into slots
  from public.ai_jobs where job_type = 'parse_document' and status = 'processing';

  return query
  with candidates as (
    select job.id
    from public.ai_jobs as job
    join public.documents as document
      on document.id = job.document_id
      and document.project_id = job.project_id
      and document.processing_status = 'queued'
    where job.job_type = 'parse_document'
      and job.status = 'queued'
      and job.available_at <= now()
    order by job.created_at, job.id
    limit least(slots, 1)
    for update of job, document skip locked
  ),
  claimed as (
    update public.ai_jobs as job
    set status = 'processing', attempt_count = job.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = now(), lease_expires_at = now() + interval '30 minutes',
        error_code = null, error_message = null, completed_at = null, updated_at = now(),
        metadata = job.metadata || jsonb_build_object('claimed_by', 'n8n', 'claim_issued_at', now())
    from candidates
    where job.id = candidates.id
    returning job.*
  ),
  synced_documents as (
    update public.documents as document
    set processing_status = 'processing', processing_error = null, updated_at = now()
    from claimed
    where document.id = claimed.document_id
      and document.project_id = claimed.project_id
    returning document.id
  )
  select claimed.* from claimed;
end;
$$;

--
-- Name: complete_archive_cleanup(uuid, uuid, uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.complete_archive_cleanup(p_project_id uuid, p_submission_id uuid, p_attempt_token uuid, p_manifest jsonb) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if public.current_app_user_id() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to upload evidence for this project.';
  end if;

  update public.document_upload_submissions
  set
    archive_storage_path = null,
    archive_manifest = p_manifest || jsonb_build_object(
      'completedStoragePath', archive_storage_path, 'attemptToken', null, 'claimStartedAt', null
    )
  where id = p_submission_id
    and project_id = p_project_id
    and created_by = public.current_app_user_id()
    and (archive_manifest->>'attemptToken') = p_attempt_token::text;

  return found;
end;
$$;

--
-- Name: complete_document_job(uuid, uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.complete_document_job(p_job_id uuid, p_claim_token uuid, p_result jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  outcome jsonb;
  published_job public.ai_jobs%rowtype;
begin
  outcome := public.complete_document_job_publication_guard(p_job_id, p_claim_token, p_result);

  -- Only a real publication queues an assessment. An idempotent repeat
  -- ('already_completed') publishes nothing new and must not bump a generation.
  if outcome->>'status' = 'completed' then
    select * into published_job from public.ai_jobs where id = p_job_id;
    if found then
      perform public.signal_assurance_assessment_for_document(
        published_job.project_id, published_job.document_id, 'document_publication');
    end if;
  end if;

  return outcome;
end;
$$;

--
-- Name: complete_document_job_publication_guard(uuid, uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.complete_document_job_publication_guard(p_job_id uuid, p_claim_token uuid, p_result jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  safe_result jsonb := p_result;
  safe_snapshots jsonb := '[]'::jsonb;
  snapshot jsonb;
begin
  if jsonb_typeof(p_result) = 'object'
    and jsonb_typeof(p_result->'health_snapshots') = 'array' then
    for snapshot in select value from jsonb_array_elements(p_result->'health_snapshots')
    loop
      -- A health snapshot without a source-validated reporting date is not a
      -- dated dashboard observation. Do not substitute a document hint or the
      -- current date in the legacy publisher.
      if nullif(snapshot->>'snapshot_date', '') is null then
        continue;
      end if;

      -- Scores and coverage are not calculated from these source reports. A
      -- needs_review result keeps only its literal status text, not a promoted
      -- model status; the text remains available as a source-reported claim.
      snapshot := jsonb_set(snapshot, '{score}', 'null'::jsonb, true);
      snapshot := jsonb_set(snapshot, '{evidence_coverage}', 'null'::jsonb, true);
      if p_result->>'processing_status' = 'needs_review' then
        snapshot := jsonb_set(snapshot, '{status}', '"insufficient_evidence"'::jsonb, true);
      end if;
      safe_snapshots := safe_snapshots || jsonb_build_array(snapshot);
    end loop;
    safe_result := jsonb_set(safe_result, '{health_snapshots}', safe_snapshots, true);
  end if;

  return public.complete_document_job_unfiltered_health(p_job_id, p_claim_token, safe_result);
end;
$$;

--
-- Name: complete_document_job_unfiltered_health(uuid, uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.complete_document_job_unfiltered_health(p_job_id uuid, p_claim_token uuid, p_result jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  job public.ai_jobs%rowtype;
  run_id uuid;
  summary_id uuid;
  fact jsonb;
  snapshot jsonb;
  alert jsonb;
  action_row jsonb;
  anomaly jsonb;
  fact_id uuid;
  fact_type_value text;
  fact_ordinal integer;
  link_chunk_id uuid;
  source_row jsonb;
  source_chunk_id uuid;
  final_status text;
  run_metadata jsonb;
  result_summary jsonb;
begin
  if p_job_id is null or p_claim_token is null or p_result is null
    or jsonb_typeof(p_result) <> 'object' then
    raise exception 'Publication rejected: job id, claim token, and a result object are required.';
  end if;

  select * into job
  from public.ai_jobs
  where id = p_job_id
  for update;

  if not found then
    raise exception 'Publication rejected: document job was not found.';
  end if;

  -- Idempotent completion: the same attempt repeating itself after a lost
  -- response observes its own terminal state instead of writing again.
  if job.status in ('completed', 'needs_review') and job.claim_token = p_claim_token then
    return jsonb_build_object('status', 'already_completed', 'job_id', job.id);
  end if;

  if job.claim_token is null or job.claim_token <> p_claim_token then
    raise exception 'Publication rejected: this attempt lost ownership of the job (stale claim token).';
  end if;

  if job.status <> 'processing' then
    raise exception 'Publication rejected: job is %, not processing.', job.status;
  end if;

  if job.lease_expires_at is null or job.lease_expires_at < now() then
    raise exception 'Publication rejected: the attempt lease has expired; ownership was revoked.';
  end if;

  if job.document_id is null or job.project_id is null then
    raise exception 'Publication rejected: job has no document to publish against.';
  end if;

  final_status := coalesce(p_result->>'processing_status', 'completed');
  if final_status not in ('completed', 'needs_review') then
    raise exception 'Publication rejected: processing_status must be completed or needs_review.';
  end if;

  if jsonb_typeof(p_result->'facts') <> 'array' then
    raise exception 'Publication rejected: facts array is required.';
  end if;

  result_summary := p_result->'summary';
  if jsonb_typeof(result_summary) = 'null' then
    result_summary := null;
  end if;
  if result_summary is not null and jsonb_typeof(result_summary) <> 'object' then
    raise exception 'Publication rejected: summary must be an object or null.';
  end if;

  if result_summary is not null
    and coalesce(result_summary->>'summary_text', '') = '' then
    raise exception 'Publication rejected: summary_text is required when a summary is present.';
  end if;

  -- Remove any published output from a previous attempt before writing the
  -- consistent version. Within this transaction readers observe either the
  -- previous state or the complete new one, never a mixture.
  perform public.discard_document_job_results(p_job_id);

  run_metadata := coalesce(p_result->'extraction_run_metadata', '{}'::jsonb)
    || jsonb_build_object(
      'source', 'n8n_document_processing',
      'worker', coalesce(p_result->>'worker', 'next_document_worker'),
      'fact_count', jsonb_array_length(p_result->'facts'),
      'published_at', now()
    );

  insert into public.extraction_runs (
    project_id,
    document_id,
    ai_job_id,
    status,
    metadata
  ) values (
    job.project_id,
    job.document_id,
    job.id,
    final_status::public.document_processing_status,
    run_metadata
  )
  on conflict (ai_job_id) do update
    set
      status = excluded.status,
      metadata = excluded.metadata,
      updated_at = now()
  returning id into run_id;

  for fact, fact_ordinal in
    select value, ord - 1
    from jsonb_array_elements(p_result->'facts') with ordinality as items(value, ord)
  loop
    fact_type_value := fact->>'fact_type';

    if fact_type_value not in ('risk', 'issue', 'milestone', 'decision', 'owner_action') then
      raise exception 'Publication rejected: unknown fact_type %.', fact_type_value;
    end if;

    if coalesce(fact->>'extracted_text', '') = '' then
      continue;
    end if;

    insert into public.extracted_facts (
      project_id,
      extraction_run_id,
      fact_type,
      extracted_text,
      original_value,
      confidence,
      confirmation_state
    ) values (
      job.project_id,
      run_id,
      fact_type_value::public.extracted_fact_type,
      fact->>'extracted_text',
      coalesce(nullif(fact->>'original_value', ''), fact->>'extracted_text'),
      least(greatest(coalesce((fact->>'confidence')::numeric, 0.65), 0), 1),
      'ai_extracted'
    )
    returning id into fact_id;

    link_chunk_id := null;
    if fact->>'evidence_chunk_index' is not null then
      select id into link_chunk_id
      from public.document_chunks
      where document_id = job.document_id
        and chunk_index = (fact->>'evidence_chunk_index')::integer;
    end if;

    insert into public.evidence_links (
      project_id,
      extracted_fact_id,
      document_id,
      document_chunk_id,
      excerpt,
      confidence
    ) values (
      job.project_id,
      fact_id,
      job.document_id,
      link_chunk_id,
      coalesce(
        nullif(fact->>'evidence_excerpt', ''),
        nullif(fact->>'excerpt', '')
      ),
      least(greatest(coalesce((fact->>'confidence')::numeric, 0.65), 0), 1)
    );
  end loop;

  if result_summary is not null then
    insert into public.document_summaries (
      project_id,
      summary_text,
      confidence,
      quality_warning,
      selected_document_ids,
      metadata
    ) values (
      job.project_id,
      result_summary->>'summary_text',
      least(greatest(coalesce((result_summary->>'confidence')::numeric, 0.65), 0), 1),
      result_summary->>'quality_warning',
      array[job.document_id],
      coalesce(result_summary->'metadata', '{}'::jsonb)
        || jsonb_build_object('job_id', job.id)
    )
    returning id into summary_id;

    if jsonb_typeof(p_result->'summary_sources') = 'array' then
      for source_row in
        select value
        from jsonb_array_elements(p_result->'summary_sources')
      loop
        source_chunk_id := null;
        if source_row->>'chunk_index' is not null then
          select id into source_chunk_id
          from public.document_chunks
          where document_id = job.document_id
            and chunk_index = (source_row->>'chunk_index')::integer;
        end if;

        insert into public.document_summary_sources (
          project_id,
          summary_id,
          document_id,
          document_chunk_id,
          excerpt,
          confidence
        ) values (
          job.project_id,
          summary_id,
          job.document_id,
          source_chunk_id,
          nullif(source_row->>'excerpt', ''),
          least(greatest(coalesce((source_row->>'confidence')::numeric,
            (result_summary->>'confidence')::numeric, 0.65), 0), 1)
        );
      end loop;
    end if;
  end if;

  if jsonb_typeof(p_result->'health_snapshots') = 'array' then
    for snapshot in
      select value
      from jsonb_array_elements(p_result->'health_snapshots')
    loop
      insert into public.dashboard_health_snapshots (
        project_id,
        dimension,
        score,
        status,
        evidence_coverage,
        status_text,
        snapshot_date,
        source_summary
      ) values (
        job.project_id,
        (snapshot->>'dimension')::public.health_dimension,
        nullif(snapshot->>'score', '')::numeric,
        (snapshot->>'status')::public.health_status,
        nullif(snapshot->>'evidence_coverage', '')::numeric,
        coalesce(nullif(snapshot->>'status_text', ''), 'Insufficient evidence'),
        coalesce(nullif(snapshot->>'snapshot_date', '')::date, (select document_date_hint from public.documents where id = job.document_id), current_date),
        coalesce(nullif(snapshot->>'source_summary', ''), (select title from public.documents where id = job.document_id))
      )
      on conflict (project_id, dimension, snapshot_date) do update
        set
          score = excluded.score,
          status = excluded.status,
          evidence_coverage = excluded.evidence_coverage,
          status_text = excluded.status_text,
          source_summary = excluded.source_summary;
    end loop;
  end if;

  if jsonb_typeof(p_result->'alerts') = 'array' then
    for alert in
      select value
      from jsonb_array_elements(p_result->'alerts')
    loop
      if coalesce(alert->>'explanation', '') = '' then
        continue;
      end if;

      insert into public.dashboard_critical_alerts (
        project_id,
        severity,
        impacted_area,
        explanation,
        evidence_count,
        recommended_action,
        source_path,
        ai_job_id
      ) values (
        job.project_id,
        coalesce(alert->>'severity', 'medium')::public.alert_severity,
        coalesce(alert->>'impacted_area', 'Document intelligence'),
        alert->>'explanation',
        greatest(coalesce((alert->>'evidence_count')::integer, 1), 0),
        coalesce(alert->>'recommended_action', 'Review the source document and assign an owner.'),
        coalesce(
          nullif(alert->>'source_path', ''),
          '/app/projects/' || job.project_id::text || '/documents?document=' || job.document_id::text || '&job=' || job.id::text
        ),
        job.id
      );
    end loop;
  end if;

  if jsonb_typeof(p_result->'actions') = 'array' then
    for action_row in
      select value
      from jsonb_array_elements(p_result->'actions')
    loop
      if coalesce(action_row->>'title', '') = '' then
        continue;
      end if;

      insert into public.recommended_actions (
        project_id,
        title,
        owner_name,
        due_date,
        priority,
        status,
        source_path,
        ai_job_id
      ) values (
        job.project_id,
        action_row->>'title',
        action_row->>'owner_name',
        nullif(action_row->>'due_date', '')::date,
        coalesce(action_row->>'priority', 'medium')::public.action_priority,
        coalesce(action_row->>'status', 'open')::public.action_status,
        coalesce(
          nullif(action_row->>'source_path', ''),
          '/app/projects/' || job.project_id::text || '/anomalies?job=' || job.id::text
        ),
        job.id
      );
    end loop;
  end if;

  if jsonb_typeof(p_result->'anomalies') = 'array' then
    for anomaly in
      select value
      from jsonb_array_elements(p_result->'anomalies')
    loop
      if coalesce(anomaly->>'title', '') = ''
        or coalesce(anomaly->>'explanation', '') = '' then
        continue;
      end if;

      insert into public.anomalies (
        project_id,
        category,
        missing_field,
        severity,
        status,
        title,
        affected_item,
        explanation,
        impact,
        impact_rating,
        recommended_action,
        suggested_owners,
        evidence_count,
        absence_type,
        rationale,
        source_path,
        ai_job_id
      ) values (
        job.project_id,
        coalesce(anomaly->>'category', 'risk')::public.anomaly_category,
        anomaly->>'missing_field',
        coalesce(anomaly->>'severity', 'medium')::public.alert_severity,
        coalesce(anomaly->>'status', 'open')::public.anomaly_status,
        anomaly->>'title',
        coalesce(nullif(anomaly->>'affected_item', ''), (select title from public.documents where id = job.document_id)),
        anomaly->>'explanation',
        coalesce(anomaly->>'impact', 'Evidence requires project assurance review.'),
        coalesce(anomaly->>'impact_rating', 'Medium'),
        coalesce(anomaly->>'recommended_action', 'Review the source evidence and assign an owner.'),
        coalesce(
          (
            select array_agg(value)
            from jsonb_array_elements_text(
              case
                when jsonb_typeof(anomaly->'suggested_owners') = 'array'
                  then anomaly->'suggested_owners'
                else '[]'::jsonb
              end
            )
          ),
          '{}'::text[]
        ),
        greatest(coalesce((anomaly->>'evidence_count')::integer, 1), 0),
        coalesce(anomaly->>'absence_type', 'not_applicable')::public.evidence_absence_type,
        coalesce(anomaly->>'rationale', 'Generated from document processing output.'),
        coalesce(
          nullif(anomaly->>'source_path', ''),
          '/app/projects/' || job.project_id::text || '/documents?document=' || job.document_id::text || '&job=' || job.id::text
        ),
        job.id
      );
    end loop;
  end if;

  -- The claim token is retained on the terminal job so the same attempt can
  -- verify itself when repeating the completion after a lost response.
  update public.ai_jobs
  set
    status = final_status::public.document_processing_status,
    error_code = null,
    error_message = null,
    lease_expires_at = null,
    completed_at = now(),
    updated_at = now()
  where id = job.id;

  update public.documents
  set
    processing_status = final_status::public.document_processing_status,
    processing_error = nullif(p_result->>'processing_error', ''),
    updated_at = now()
  where id = job.document_id;

  return jsonb_build_object(
    'status',
    'completed',
    'job_id',
    job.id,
    'document_id',
    job.document_id,
    'processing_status',
    final_status,
    'extraction_run_id',
    run_id,
    'summary_id',
    summary_id,
    'fact_count',
    jsonb_array_length(p_result->'facts')
  );
end;
$$;

--
-- Name: create_document_with_job(uuid, uuid, text, text, text, bigint, text, text, text, date, boolean, text, jsonb, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_document_with_job(p_project_id uuid, p_submission_id uuid, p_archive_member_identity text, p_title text, p_file_name text, p_file_size bigint, p_mime_type text, p_storage_path text, p_document_type text, p_document_date date, p_process_automatically boolean, p_job_source text, p_job_metadata jsonb DEFAULT '{}'::jsonb, p_content_hash text DEFAULT NULL::text) RETURNS TABLE(document_id uuid, job_id uuid, queued boolean, created boolean)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_document_type public.document_type;
  existing_document public.documents%rowtype;
  new_document_id uuid;
  new_job_id uuid;
  active_job_id uuid;
begin
  if p_project_id is null or p_storage_path is null or p_file_name is null then
    raise exception 'Project, file name, and storage path are required.';
  end if;

  if public.current_app_user_id() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to upload evidence for this project.';
  end if;

  if split_part(p_storage_path, '/', 1) <> p_project_id::text then
    raise exception 'Storage path does not belong to the target project.';
  end if;

  v_document_type := coalesce(nullif(p_document_type, ''), 'unknown')::public.document_type;

  select * into existing_document
  from public.documents
  where storage_path = p_storage_path
  for update;

  if found then
    if existing_document.project_id <> p_project_id then
      raise exception 'Storage path does not belong to the target project.';
    end if;

    select jobs.id into active_job_id
    from public.ai_jobs as jobs
    where jobs.document_id = existing_document.id
      and jobs.job_type = 'parse_document'
      and jobs.status in ('queued', 'processing')
    order by jobs.created_at
    limit 1;

    return query
      select existing_document.id, active_job_id, active_job_id is not null, false;
    return;
  end if;

  begin
    insert into public.documents (
      project_id,
      uploader_id,
      submission_id,
      archive_member_identity,
      document_type,
      title,
      file_name,
      file_size,
      mime_type,
      storage_path,
      document_date,
      processing_status,
      processing_error,
      content_hash
    ) values (
      p_project_id,
      public.current_app_user_id(),
      p_submission_id,
      p_archive_member_identity,
      v_document_type,
      p_title,
      p_file_name,
      p_file_size,
      p_mime_type,
      p_storage_path,
      p_document_date,
      case when p_process_automatically then 'queued'::public.document_processing_status else 'needs_review'::public.document_processing_status end,
      case
        when p_process_automatically then null
        else 'File retained as reference evidence; this format is not automatically analyzed.'
      end,
      -- Content identity crosses the atomic boundary: checkpoint readers only
      -- trust findings attributable to the document's current content.
      nullif(p_content_hash, '')
    )
    returning id into new_document_id;
  exception
    when unique_violation then
      -- A concurrent finalize won the race: prefer the row for this storage
      -- path, otherwise the canonical row for this submission/member identity
      -- (its candidate path may differ from ours).
      select * into existing_document
      from public.documents
      where storage_path = p_storage_path;

      if not found and p_archive_member_identity is not null and p_submission_id is not null then
        select * into existing_document
        from public.documents
        where project_id = p_project_id
          and submission_id = p_submission_id
          and archive_member_identity = p_archive_member_identity;
      end if;

      if not found then
        raise;
      end if;
      if existing_document.project_id <> p_project_id then
        raise exception 'Storage path does not belong to the target project.';
      end if;

      select jobs.id into active_job_id
      from public.ai_jobs as jobs
      where jobs.document_id = existing_document.id
        and jobs.job_type = 'parse_document'
        and jobs.status in ('queued', 'processing')
      order by jobs.created_at
      limit 1;

      return query
        select existing_document.id, active_job_id, active_job_id is not null, false;
      return;
  end;

  if p_process_automatically then
    insert into public.ai_jobs (
      project_id,
      document_id,
      job_type,
      status,
      metadata
    ) values (
      p_project_id,
      new_document_id,
      'parse_document',
      'queued',
      coalesce(p_job_metadata, '{}'::jsonb)
        || jsonb_build_object('source', coalesce(p_job_source, 'zip_import'))
    )
    returning id into new_job_id;

    return query
      select new_document_id, new_job_id, true, true;
  else
    return query
      select new_document_id, null::uuid, false, true;
  end if;
end;
$$;

--
-- Name: discard_document_job_results(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.discard_document_job_results(discard_job_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  delete from public.evidence_links
  where extracted_fact_id in (
    select fact.id
    from public.extracted_facts as fact
    join public.extraction_runs as run on run.id = fact.extraction_run_id
    where run.ai_job_id = discard_job_id
  );

  delete from public.extracted_facts
  where extraction_run_id in (
    select id from public.extraction_runs where ai_job_id = discard_job_id
  );

  delete from public.document_summary_sources
  where summary_id in (
    select id
    from public.document_summaries
    where metadata ->> 'job_id' = discard_job_id::text
  );

  delete from public.document_summaries
  where metadata ->> 'job_id' = discard_job_id::text;

  -- Explicit lineage wins: a row stamped with another job's ai_job_id is never
  -- removed by this job's cleanup, even if its source_path carries this job's
  -- legacy marker. The marker fallback only covers rows published before the
  -- lineage column existed.
  delete from public.dashboard_critical_alerts
  where ai_job_id = discard_job_id
    or (ai_job_id is null and source_path like '%job=' || discard_job_id::text || '%');

  delete from public.recommended_actions
  where ai_job_id = discard_job_id
    or (ai_job_id is null and source_path like '%job=' || discard_job_id::text || '%');

  delete from public.anomalies
  where ai_job_id = discard_job_id
    or (ai_job_id is null and source_path like '%job=' || discard_job_id::text || '%');

  delete from public.extraction_runs
  where ai_job_id = discard_job_id;
end;
$$;

--
-- Name: enqueue_assurance_assessment(uuid, date, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enqueue_assurance_assessment(p_project_id uuid, p_cutoff date, p_reason text DEFAULT 'publication'::text) RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  job public.assurance_assessment_jobs%rowtype;
begin
  if p_project_id is null or p_cutoff is null then
    raise exception 'A project and an explicit cut-off are required to queue an assessment.';
  end if;
  if not exists (select 1 from public.projects where id = p_project_id) then
    raise exception 'Project was not found.';
  end if;

  -- One statement: a concurrent publication for the same project and cut-off
  -- coalesces here instead of raising a unique violation inside publication.
  insert into public.assurance_assessment_jobs (project_id, cutoff, reason)
  values (p_project_id, p_cutoff, left(coalesce(p_reason, 'publication'), 200))
  on conflict (project_id, cutoff) do update
  set generation = public.assurance_assessment_jobs.generation + 1,
      reason = excluded.reason,
      -- A new request is a new, genuine event: give it a fresh attempt budget
      -- and queue it again so a succeeded or failed run is re-derived.
      status = case
        when public.assurance_assessment_jobs.status = 'processing' then 'processing'
        else 'queued' end,
      attempt_count = 0,
      last_error = null,
      available_at = case
        when public.assurance_assessment_jobs.status = 'processing'
          then public.assurance_assessment_jobs.available_at
        else now() end,
      updated_at = now()
  returning * into job;

  update public.assurance_assessment_snapshots
  set status = 'stale',
      metadata = metadata || jsonb_build_object(
        'stale_at', now(), 'stale_reason', left(coalesce(p_reason, 'publication'), 200))
  where project_id = p_project_id and cutoff = p_cutoff
    and superseded_at is null and status in ('partial', 'complete');

  return job.generation;
end;
$$;

--
-- Name: extend_document_job_lease(uuid, uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.extend_document_job_lease(p_job_id uuid, p_claim_token uuid, p_minutes integer DEFAULT 15) RETURNS timestamp with time zone
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  new_expiry timestamptz;
begin
  if p_minutes is null or p_minutes < 1 or p_minutes > 30 then
    raise exception 'Lease extension must be between 1 and 30 minutes.';
  end if;

  update public.ai_jobs
  set
    lease_expires_at = now() + make_interval(mins => p_minutes),
    updated_at = now()
  where id = p_job_id
    and claim_token = p_claim_token
    and status = 'processing'
    and lease_expires_at is not null
    and lease_expires_at > now()
  returning lease_expires_at into new_expiry;

  if not found then
    raise exception 'Lease extension rejected: this attempt does not own the job or its lease expired.';
  end if;

  return new_expiry;
end;
$$;

--
-- Name: fail_archive_upload(uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fail_archive_upload(p_project_id uuid, p_submission_id uuid, p_archive_storage_path text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_submission public.document_upload_submissions%rowtype;
  v_manifest jsonb;
begin
  if public.current_app_user_id() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to upload evidence for this project.';
  end if;

  select * into v_submission
  from public.document_upload_submissions
  where id = p_submission_id
    and project_id = p_project_id
    and created_by = public.current_app_user_id()
  for update;

  if not found then
    return false;
  end if;
  if p_archive_storage_path is null or v_submission.archive_storage_path is distinct from p_archive_storage_path then
    return false;
  end if;

  v_manifest := case
    when jsonb_typeof(v_submission.archive_manifest) = 'object' then v_submission.archive_manifest
    else '{}'::jsonb
  end;
  if coalesce(v_manifest->>'status', 'uploading') not in ('uploading', 'upload_failed') then
    return false;
  end if;

  update public.document_upload_submissions
  set archive_manifest = v_manifest || jsonb_build_object('status', 'upload_failed')
  where id = p_submission_id;

  return true;
end;
$$;

--
-- Name: fail_assurance_assessment_job(uuid, uuid, text, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fail_assurance_assessment_job(p_job_id uuid, p_claim_token uuid, p_error text, p_retryable boolean DEFAULT true) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  job public.assurance_assessment_jobs%rowtype;
  message text := left(coalesce(p_error, 'Assessment failed.'), 1000);
begin
  select * into job from public.assurance_assessment_jobs where id = p_job_id for update;
  if not found then
    raise exception 'Assessment job was not found.';
  end if;
  -- A lost or expired claim is not this attempt's failure to report; recovery
  -- owns the row from here.
  if job.claim_token is null or job.claim_token <> p_claim_token or job.status <> 'processing'
    or job.lease_expires_at is null or job.lease_expires_at < now() then
    return jsonb_build_object('status', 'lost', 'job_id', job.id);
  end if;

  if p_retryable and job.attempt_count < job.max_attempts then
    update public.assurance_assessment_jobs
    set status = 'queued', claim_token = null, claimed_at = null, lease_expires_at = null,
        available_at = now() + (least(job.attempt_count, 6) * interval '2 minutes'),
        last_error = message, updated_at = now()
    where id = job.id;
    return jsonb_build_object('status', 'retry_scheduled', 'job_id', job.id,
      'attempt_count', job.attempt_count, 'max_attempts', job.max_attempts);
  end if;

  update public.assurance_assessment_jobs
  set status = 'failed', claim_token = null, claimed_at = null, lease_expires_at = null,
      last_error = message, updated_at = now()
  where id = job.id;
  perform public.record_assessment_failure(job.id, message);
  return jsonb_build_object('status', 'failed', 'job_id', job.id);
end;
$$;

--
-- Name: fail_document_job_attempt(uuid, uuid, uuid, uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fail_document_job_attempt(fail_job_id uuid, fail_project_id uuid, fail_document_id uuid, fail_claim_token uuid, fail_error_code text, fail_error_message text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  job public.ai_jobs%rowtype;
  failed_at timestamptz := now();
begin
  select * into job
  from public.ai_jobs
  where id = fail_job_id
    and project_id = fail_project_id
    and document_id = fail_document_id
    and job_type = 'parse_document'
    and status = 'processing'
  for update;

  if not found then
    return false;
  end if;

  if job.claim_token is null or job.claim_token <> fail_claim_token then
    return false;
  end if;

  if job.lease_expires_at is null or job.lease_expires_at < now() then
    return false;
  end if;

  update public.extraction_runs
  set
    status = 'failed',
    metadata = metadata || jsonb_build_object(
      'error_code', left(fail_error_code, 100),
      'error_message', left(fail_error_message, 1000),
      'failed_at', failed_at
    ),
    updated_at = failed_at
  where ai_job_id = job.id
    and project_id = job.project_id
    and document_id = job.document_id;

  update public.documents
  set
    processing_status = 'failed',
    processing_error = left(fail_error_message, 1000),
    updated_at = failed_at
  where id = job.document_id
    and project_id = job.project_id;

  update public.ai_jobs
  set
    status = 'failed',
    error_code = left(fail_error_code, 100),
    error_message = left(fail_error_message, 1000),
    claim_token = null,
    claimed_at = null,
    lease_expires_at = null,
    completed_at = failed_at,
    updated_at = failed_at
  where id = job.id;
  return true;
end;
$$;

--
-- Name: fail_document_upload(uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fail_document_upload(p_project_id uuid, p_document_id uuid, p_storage_path text DEFAULT NULL::text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_document public.documents%rowtype;
begin
  if public.current_app_user_id() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to upload evidence for this project.';
  end if;

  select * into v_document
  from public.documents
  where id = p_document_id
    and project_id = p_project_id
    and uploader_id = public.current_app_user_id()
  for update;

  if not found then
    return false;
  end if;
  if v_document.storage_path is distinct from p_storage_path then
    return false;
  end if;
  if v_document.processing_status <> 'uploaded' or v_document.content_hash is not null then
    return false;
  end if;
  if exists (
    select 1
    from public.ai_jobs
    where document_id = p_document_id
      and job_type = 'parse_document'
      and status in ('queued', 'processing')
  ) then
    return false;
  end if;

  update public.documents
  set
    processing_status = 'failed'::public.document_processing_status,
    processing_error = 'File upload interrupted. Retry the upload.',
    updated_at = now()
  where id = p_document_id;

  return true;
end;
$$;

--
-- Name: finalize_document_upload(uuid, uuid, text, text, bigint, text, text, text, text, text, date, date, text, boolean, text, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.finalize_document_upload(p_project_id uuid, p_submission_id uuid, p_storage_path text, p_file_name text, p_file_size bigint, p_mime_type text, p_content_hash text, p_title text, p_document_type text, p_document_type_hint text, p_document_date date, p_reporting_period date, p_workstream text, p_process_automatically boolean, p_source text DEFAULT 'upload'::text, p_process_error text DEFAULT NULL::text, p_attempt_id uuid DEFAULT NULL::uuid) RETURNS TABLE(document_id uuid, job_id uuid, queued boolean, processing_status text, created boolean)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_document public.documents%rowtype;
  v_active_job_id uuid;
  v_active_status text;
  v_latest_job_id uuid;
  v_latest_status text;
  v_latest_path text;
  v_latest_hash text;
  v_new_job_id uuid;
  v_status public.document_processing_status;
begin
  if public.current_app_user_id() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to upload evidence for this project.';
  end if;
  if p_project_id is null or p_storage_path is null or p_file_name is null
    or p_content_hash is null or p_file_size is null or p_file_size <= 0 then
    raise exception 'Project, file name, size, storage path, and content hash are required.';
  end if;
  if split_part(p_storage_path, '/', 1) <> p_project_id::text then
    raise exception 'Storage path does not belong to the target project.';
  end if;
  if p_submission_id is not null and not exists (
    select 1
    from public.document_upload_submissions
    where id = p_submission_id
      and project_id = p_project_id
  ) then
    raise exception 'Evidence submission was not found in this project.';
  end if;

  select * into v_document
  from public.documents
  where (p_attempt_id is not null and project_id = p_project_id and upload_attempt_id = p_attempt_id)
     or (p_attempt_id is null and storage_path = p_storage_path)
  for update;

  -- Both attempt-based and legacy path-based requests need a prepared row.
  if not found or v_document.storage_path <> p_storage_path then
    raise exception 'This upload attempt is no longer current.';
  end if;
  if v_document.project_id <> p_project_id then
    raise exception 'Storage path does not belong to the target project.';
  end if;
  if v_document.uploader_id is distinct from public.current_app_user_id() then
    raise exception 'Not authorized to finalize this upload.';
  end if;
  if p_submission_id is not null and v_document.submission_id is distinct from p_submission_id then
    raise exception 'This upload attempt is no longer current.';
  end if;

  select jobs.id, jobs.status::text
  into v_active_job_id, v_active_status
  from public.ai_jobs as jobs
  where jobs.document_id = v_document.id
    and jobs.job_type = 'parse_document'
    and jobs.status in ('queued', 'processing')
  order by jobs.created_at desc, jobs.id desc
  limit 1;

  select jobs.id, jobs.status::text, jobs.metadata->>'upload_storage_path', jobs.metadata->>'upload_content_hash'
  into v_latest_job_id, v_latest_status, v_latest_path, v_latest_hash
  from public.ai_jobs as jobs
  where jobs.document_id = v_document.id
    and jobs.job_type = 'parse_document'
  order by jobs.created_at desc, jobs.id desc
  limit 1;

  if v_active_job_id is not null then
    if v_latest_path is not null and v_latest_path <> p_storage_path then
      raise exception 'This upload attempt is no longer current.';
    end if;
    if v_document.content_hash is not null and v_document.content_hash <> p_content_hash then
      raise exception 'This upload attempt was already finalized with different content.';
    end if;
    -- Repair drift left by an overlapping finalize: the active attempt owns
    -- the state, so the document follows the job instead of regressing.
    v_status := v_active_status::public.document_processing_status;
    update public.documents
    set processing_status = v_status, updated_at = now()
    where id = v_document.id
      and documents.processing_status is distinct from v_status;
    return query select v_document.id, v_active_job_id, true, v_active_status, false;
    return;
  end if;

  if v_document.content_hash is not null and v_document.content_hash <> p_content_hash then
    raise exception 'This upload attempt was already finalized with different content.';
  end if;

  if v_latest_job_id is not null
    and v_latest_status in ('completed', 'needs_review', 'failed', 'cancelled')
    and coalesce(v_latest_path, '') = p_storage_path
    and coalesce(v_latest_hash, '') = p_content_hash then
    -- Exact replay of the same attempt and content: return the terminal job
    -- and repair any drifted document status instead of queueing again.
    v_status := case when v_document.processing_status in ('uploaded', 'queued', 'processing')
      then v_latest_status::public.document_processing_status else v_document.processing_status end;
    update public.documents
    set
      processing_status = v_status,
      content_hash = coalesce(content_hash, p_content_hash),
      updated_at = now()
    where id = v_document.id
      and documents.processing_status in ('uploaded', 'queued', 'processing');
    return query select v_document.id, v_latest_job_id, false, v_status::text, false;
    return;
  end if;

  if v_document.content_hash is not null and v_document.processing_status = 'needs_review' then
    return query select v_document.id, null::uuid, false, 'needs_review'::text, false;
    return;
  end if;

  update public.documents
  set
    content_hash = p_content_hash,
    file_size = p_file_size,
    file_name = p_file_name,
    mime_type = p_mime_type,
    title = coalesce(nullif(p_title, ''), title),
    document_type = coalesce(nullif(p_document_type, ''), 'unknown')::public.document_type,
    document_type_hint = nullif(p_document_type_hint, '')::public.document_type,
    document_date_hint = p_document_date,
    reporting_period_hint = p_reporting_period,
    workstream_hint = p_workstream,
    submission_id = coalesce(submission_id, p_submission_id),
    processing_status = case
      when p_process_automatically then 'uploaded'::public.document_processing_status
      else 'needs_review'::public.document_processing_status
    end,
    processing_error = case when p_process_automatically then null else p_process_error end,
    updated_at = now()
  where id = v_document.id;

  if p_process_automatically then
    insert into public.ai_jobs (
      project_id,
      document_id,
      job_type,
      status,
      metadata
    ) values (
      p_project_id,
      v_document.id,
      'parse_document',
      'queued',
      jsonb_build_object(
        'source', coalesce(p_source, 'upload'),
        'upload_storage_path', p_storage_path,
        'upload_content_hash', p_content_hash
      )
    )
    returning id into v_new_job_id;

    update public.documents
    set processing_status = 'queued'::public.document_processing_status,
        processing_error = null,
        updated_at = now()
    where id = v_document.id;

    return query select v_document.id, v_new_job_id, true, 'queued'::text, false;
    return;
  end if;

  return query select v_document.id, null::uuid, false, 'needs_review'::text, false;
end;
$$;

--
-- Name: finish_assurance_analysis(uuid, uuid, uuid, jsonb, jsonb, jsonb, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.finish_assurance_analysis(p_project_id uuid, p_review_id uuid, p_attempt_id uuid, p_findings jsonb DEFAULT NULL::jsonb, p_actions jsonb DEFAULT '[]'::jsonb, p_metadata jsonb DEFAULT '{}'::jsonb, p_error text DEFAULT NULL::text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare r public.assurance_reviews; attempt jsonb; s jsonb; refs jsonb; f jsonb; a jsonb;
  failure text := p_error; completed timestamptz := clock_timestamp(); inserted_id uuid;
begin
  r := public.lock_assurance_review(p_project_id, p_review_id);
  attempt := r.analysis_metadata->'latest_attempt';
  if attempt->>'id' is distinct from p_attempt_id::text or attempt->>'outcome' is distinct from 'analyzing'
    then return false; end if;
  if (attempt->>'lease_until')::timestamptz <= clock_timestamp()
    then failure := 'Analysis attempt expired. Run analysis again.'; end if;
  begin
    s := public.assurance_source_snapshot(p_project_id, p_review_id);
    refs := public.assurance_reference_snapshot(p_project_id, p_review_id);
  exception when others then failure := 'Selected evidence or comparison references are no longer available.';
  end;
  if s->>'fingerprint' is distinct from attempt->>'fingerprint'
    then failure := 'Evidence changed during analysis. Run analysis again.'; end if;
  if refs is not null and refs->>'fingerprint' is distinct from attempt->>'reference_fingerprint'
    then failure := 'Approved comparison references changed during analysis. Run analysis again.'; end if;
  if failure is not null then
    update public.assurance_reviews set status = 'analysis_failed', current_step = 'analysis',
      analysis_error = left(failure,1000),
      analysis_metadata = jsonb_set(analysis_metadata, '{latest_attempt}', attempt ||
        jsonb_build_object('outcome','analysis_failed','finished_at',completed)), updated_at = completed
      where id = p_review_id and project_id = p_project_id;
    return false;
  end if;
  if jsonb_typeof(p_findings) is distinct from 'array' or jsonb_array_length(p_findings) <> 3
    then raise exception 'Publish all three domain findings together.'; end if;
  if (select count(distinct x->>'domain') from jsonb_array_elements(p_findings) x
    where x->>'domain' in ('budget','schedule','risk')) <> 3
    then raise exception 'Publish Budget, Schedule, and Risk exactly once.'; end if;
  delete from public.assurance_actions where project_id = p_project_id and review_id = p_review_id;
  delete from public.assurance_findings where project_id = p_project_id and review_id = p_review_id;
  for f in select value from jsonb_array_elements(p_findings) loop
    insert into public.assurance_findings(project_id,review_id,domain,condition,severity,headline,explanation,
      baseline_value,current_value,variance,required_evidence,baseline_document_ids,current_document_ids,
      source_excerpts,confidence,provenance)
    values(p_project_id,p_review_id,f->>'domain',f->>'condition',f->>'severity',f->>'headline',f->>'explanation',
      f->'baselineValue',f->'currentValue',f->'variance',
      array(select jsonb_array_elements_text(f->'requiredEvidence')),
      array(select jsonb_array_elements_text(s->'baseline_ids'))::uuid[],
      array(select jsonb_array_elements_text(s->'current_ids'))::uuid[],f->'sourceExcerpts',
      (f->>'confidence')::numeric, coalesce(p_metadata,'{}'::jsonb) ||
        jsonb_build_object('analysis_attempt_id',p_attempt_id)) returning id into inserted_id;
    for a in select value from jsonb_array_elements(p_actions) where value->>'domain' = f->>'domain' loop
      insert into public.assurance_actions(project_id,review_id,finding_id,title,priority,status)
        values(p_project_id,p_review_id,inserted_id,a->>'title',a->>'priority','open');
    end loop;
  end loop;
  update public.assurance_reviews set status = 'findings_ready', current_step = 'findings', analysis_error = null,
    approved_at = null, reviewed_by = null,
    analysis_metadata = analysis_metadata || coalesce(p_metadata,'{}'::jsonb) || jsonb_build_object(
      'completed_at',completed,'latest_attempt',attempt || jsonb_build_object('outcome','succeeded','finished_at',completed),
      'last_success',jsonb_build_object('id',p_attempt_id,'completed_at',completed,
        'fingerprint',s->>'fingerprint','reference_fingerprint',refs->>'fingerprint',
        'reference_versions',refs->'versions'),
      'baseline_document_count',jsonb_array_length(s->'baseline_ids'),
      'current_document_count',jsonb_array_length(s->'current_ids')),
    updated_at = completed where id = p_review_id and project_id = p_project_id;
  return true;
end;
$$;

--
-- Name: finish_assurance_analysis_with_decision_fingerprint(uuid, uuid, uuid, jsonb, jsonb, jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.finish_assurance_analysis_with_decision_fingerprint(p_project_id uuid, p_review_id uuid, p_attempt_id uuid, p_findings jsonb, p_actions jsonb DEFAULT '[]'::jsonb, p_metadata jsonb DEFAULT '{}'::jsonb, p_result_metadata jsonb DEFAULT '{}'::jsonb) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare published boolean; snapshot jsonb;
begin
  snapshot := public.assurance_observation_decisions_snapshot(p_project_id, p_review_id);
  published := public.finish_assurance_analysis_with_results(
    p_project_id, p_review_id, p_attempt_id, p_findings, p_actions, p_metadata, p_result_metadata
  );
  if not coalesce(published, false) then
    return false;
  end if;
  update public.assurance_reviews
  set analysis_metadata = analysis_metadata
    || jsonb_build_object(
      'last_success', jsonb_set(
        coalesce(analysis_metadata->'last_success', '{}'::jsonb),
        '{observation_decision_fingerprint}', to_jsonb(snapshot->>'fingerprint')),
      'latest_attempt', jsonb_set(
        coalesce(analysis_metadata->'latest_attempt', '{}'::jsonb),
        '{observation_decision_fingerprint}', to_jsonb(snapshot->>'fingerprint')))
    , updated_at = clock_timestamp()
  where id = p_review_id and project_id = p_project_id;
  if not found then
    raise exception 'Assurance review disappeared while recording the decision fingerprint.';
  end if;
  return true;
end;
$$;

--
-- Name: finish_assurance_analysis_with_results(uuid, uuid, uuid, jsonb, jsonb, jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.finish_assurance_analysis_with_results(p_project_id uuid, p_review_id uuid, p_attempt_id uuid, p_findings jsonb, p_actions jsonb DEFAULT '[]'::jsonb, p_metadata jsonb DEFAULT '{}'::jsonb, p_result_metadata jsonb DEFAULT '{}'::jsonb) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare published boolean;
begin
  if jsonb_typeof(coalesce(p_result_metadata, '{}'::jsonb)) is distinct from 'object' then
    raise exception 'Analysis result metadata must be an object.';
  end if;
  if exists (
    select 1 from jsonb_object_keys(coalesce(p_result_metadata, '{}'::jsonb)) as result_keys(key)
    where key not in (
      'wbs_budget_findings', 'wbs_scope_candidates',
      'schedule_milestone_comparisons', 'schedule_milestone_labels',
      'progress_observations', 'progress_source_observations',
      'progress_source_rag_claims', 'progress_rag_rule',
      'progress_computed_statuses',
      'risk_item_findings', 'risk_unidentified_items', 'risk_source_ids', 'risk_source_scales'
    )
  ) then
    raise exception 'Analysis result metadata contains an unsupported key.';
  end if;

  published := public.finish_assurance_analysis(
    p_project_id, p_review_id, p_attempt_id, p_findings, p_actions, p_metadata, null
  );
  if not coalesce(published, false) then
    return false;
  end if;

  update public.assurance_reviews
  set analysis_metadata = coalesce(analysis_metadata, '{}'::jsonb) || coalesce(p_result_metadata, '{}'::jsonb),
    updated_at = clock_timestamp()
  where id = p_review_id and project_id = p_project_id;
  if not found then
    raise exception 'Assurance review disappeared while publishing analysis metadata.';
  end if;
  return true;
end;
$$;

--
-- Name: get_assessment_report_snapshot(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_assessment_report_snapshot(p_project_id uuid, p_cutoff date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if public.current_app_user_id() is null or not public.is_project_member(p_project_id) then
    raise exception 'Project membership is required.';
  end if;
  return public.assurance_automatic_report_snapshot(p_project_id, p_cutoff);
end;
$$;

--
-- Name: get_assurance_analysis_state(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_assurance_analysis_state(p_project_id uuid, p_review_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare r public.assurance_reviews;
begin
  if public.current_app_user_id() is null or not public.is_project_member(p_project_id)
    then raise exception 'Project membership is required.'; end if;
  perform 1 from public.projects where id = p_project_id for share;
  if not found then raise exception 'Project was not found.'; end if;
  select * into r from public.assurance_reviews where id = p_review_id and project_id = p_project_id for share;
  if not found then raise exception 'Assurance review was not found in this project.'; end if;
  return jsonb_build_object('current',public.assurance_analysis_is_current(p_project_id,p_review_id),
    'status',r.status,'latest_attempt',r.analysis_metadata->'latest_attempt',
    'last_success',r.analysis_metadata->'last_success');
end;
$$;

--
-- Name: get_assurance_current_review_ids(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_assurance_current_review_ids(p_project_id uuid) RETURNS uuid[]
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare current_ids uuid[];
begin
  if public.current_app_user_id() is null or not public.is_project_member(p_project_id) then
    raise exception 'Project membership is required.';
  end if;
  perform 1 from public.projects where id = p_project_id for share;
  if not found then raise exception 'Project was not found.'; end if;
  select coalesce(array_agg(r.id order by r.reporting_period desc), '{}'::uuid[])
    into current_ids
    from public.assurance_reviews r
    where r.project_id = p_project_id
      and r.status in ('findings_ready', 'report_draft', 'approved')
      and public.assurance_analysis_is_current(p_project_id, r.id);
  return current_ids;
end;
$$;

--
-- Name: get_latest_assessment_snapshot(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_latest_assessment_snapshot(p_project_id uuid, p_cutoff date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  target date := p_cutoff;
  snapshot jsonb;
  job jsonb;
begin
  if public.current_app_user_id() is null or not public.is_project_member(p_project_id) then
    raise exception 'Project membership is required.';
  end if;
  if target is null then
    select max(cutoff) into target from (
      select s.cutoff from public.assurance_assessment_snapshots s
        where s.project_id = p_project_id and s.superseded_at is null
      union all
      select j.cutoff from public.assurance_assessment_jobs j where j.project_id = p_project_id
    ) known;
  end if;
  if target is null then
    return jsonb_build_object('project_id', p_project_id, 'cutoff', null,
      'status', 'none', 'snapshot', null, 'job', null);
  end if;

  select to_jsonb(s) into snapshot
  from public.assurance_assessment_snapshots s
  where s.project_id = p_project_id and s.cutoff = target and s.superseded_at is null
  order by s.generation desc limit 1;
  select to_jsonb(j) into job
  from public.assurance_assessment_jobs j
  where j.project_id = p_project_id and j.cutoff = target;

  return jsonb_build_object(
    'project_id', p_project_id,
    'cutoff', target,
    'status', coalesce(snapshot->>'status', job->>'status', 'none'),
    'pending_generation', coalesce(job->>'generation', '0')::bigint
      > coalesce(job->>'published_generation', '0')::bigint,
    'snapshot', snapshot,
    'job', job);
end;
$$;

--
-- Name: get_project_assessment_periods(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_project_assessment_periods(p_project_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare periods jsonb;
begin
  if public.current_app_user_id() is null or not public.is_project_member(p_project_id) then
    raise exception 'Project membership is required.';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'cutoff', known.cutoff,
      'snapshot_id', known.snapshot_id,
      'status', coalesce(known.snapshot_status, known.job_status, 'none'),
      'published_at', known.published_at,
      'fingerprint', known.fingerprint,
      'job_status', known.job_status,
      'pending', known.pending
    ) order by known.cutoff desc), '[]'::jsonb)
  into periods
  from (
    select coalesce(s.cutoff, j.cutoff) as cutoff,
      s.id as snapshot_id,
      s.status as snapshot_status,
      s.published_at,
      s.fingerprint,
      j.status as job_status,
      coalesce(j.generation, 0) > coalesce(j.published_generation, 0) as pending
    from public.assurance_assessment_snapshots s
    full join public.assurance_assessment_jobs j
      on j.project_id = s.project_id and j.cutoff = s.cutoff
    where coalesce(s.project_id, j.project_id) = p_project_id
      and (s.id is null or s.superseded_at is null)
  ) known;
  return periods;
end;
$$;

--
-- Name: guard_progress_rag_rule_version(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guard_progress_rag_rule_version() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  if tg_op = 'DELETE' then
    -- Direct deletion would erase an approved version; a nested FK cascade
    -- from deleting its owning project is the sole exception.
    if pg_trigger_depth() > 1 then
      return old;
    end if;
    raise exception 'Approved progress RAG rule versions cannot be deleted.';
  end if;
  perform 1 from public.projects where id = old.project_id for update;
  if not found then raise exception 'Project was not found.'; end if;
  if old.state <> 'active'
    or new.state <> 'superseded'
    or new.superseded_at is null
    or new.id is distinct from old.id
    or new.project_id is distinct from old.project_id
    or new.rule_version is distinct from old.rule_version
    or new.thresholds is distinct from old.thresholds
    or new.note is distinct from old.note
    or new.approved_by is distinct from old.approved_by
    or new.approved_at is distinct from old.approved_at
    or new.created_at is distinct from old.created_at
  then
    raise exception 'A progress RAG rule version is immutable; only active-to-superseded is allowed.';
  end if;
  return new;
end;
$$;

--
-- Name: invalidate_assurance_observation_results(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.invalidate_assurance_observation_results(p_project_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  r record;
  snapshot jsonb;
  success jsonb;
  attempt jsonb;
begin
  for r in
    select id, status, analysis_metadata from public.assurance_reviews
    where project_id = p_project_id and status in ('analyzing', 'findings_ready', 'report_draft', 'approved')
    order by id for update
  loop
    success := r.analysis_metadata->'last_success';
    attempt := r.analysis_metadata->'latest_attempt';
    if success->>'id' is null and not (
      r.status = 'analyzing' and attempt->>'outcome' = 'analyzing'
    ) then continue; end if;
    snapshot := null;
    begin
      snapshot := public.assurance_observation_decisions_snapshot(p_project_id, r.id);
    exception when others then
      snapshot := null;
    end;
    if snapshot is null then continue; end if;
    if success->>'id' is not null
      and (success->>'observation_decision_fingerprint') is not null
      and (success->>'observation_decision_fingerprint') is distinct from snapshot->>'fingerprint'
      or (r.status = 'analyzing' and attempt->>'outcome' = 'analyzing'
        and (attempt->>'observation_decision_fingerprint') is distinct from snapshot->>'fingerprint') then
      update public.assurance_reviews set status = 'evidence_ready', current_step = 'analysis',
        analysis_error = 'Reviewer decisions changed. Run the analysis again.',
        approved_at = null, reviewed_by = null,
        analysis_metadata = analysis_metadata || jsonb_build_object(
          'observation_decision_invalidation', jsonb_build_object(
            'reason', 'Reviewer decisions changed', 'at', clock_timestamp()
          )
        ) || case when attempt->>'outcome' = 'analyzing' then
          jsonb_build_object('latest_attempt', attempt || jsonb_build_object(
            'outcome', 'invalidated', 'finished_at', clock_timestamp()
          )) else '{}'::jsonb end,
        updated_at = clock_timestamp()
      where id = r.id and project_id = p_project_id;
    end if;
  end loop;
end;
$$;

--
-- Name: invalidate_assurance_prior_risk_change(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.invalidate_assurance_prior_risk_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare project_ids uuid[]; project_id uuid;
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if tg_op = 'DELETE' then
    project_ids := array[old.project_id];
  elsif tg_op = 'INSERT' then
    project_ids := array[new.project_id];
  elsif old.project_id is distinct from new.project_id then
    project_ids := array[least(old.project_id, new.project_id), greatest(old.project_id, new.project_id)];
  else
    project_ids := array[new.project_id];
  end if;
  foreach project_id in array project_ids loop
    if tg_table_name <> 'assurance_reviews' or tg_op = 'INSERT' then
      perform 1 from public.projects where id = project_id for no key update;
      if not found then continue; end if;
    end if;
    if tg_table_name = 'assurance_observation_decisions' then
      -- Keep ticket 03's specific decision reason before prior-risk reference
      -- invalidation makes the same result inactive.
      perform public.invalidate_assurance_observation_results(project_id);
    end if;
    if tg_table_name = 'assurance_observation_decisions' then
      -- Ticket 03 owns invalidation for selected decisions. Ticket 05 checks
      -- only comparison references here (prior decisions/newer review), so its
      -- source-change reason cannot overwrite ticket 03's reviewer-specific one.
      perform public.invalidate_assurance_reference_results(project_id, false);
    else
      perform public.invalidate_assurance_reference_results(project_id);
    end if;
  end loop;
  return null;
end;
$$;

--
-- Name: invalidate_assurance_reference_results(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.invalidate_assurance_reference_results(p_project_id uuid) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select public.invalidate_assurance_reference_results(p_project_id, true);
$$;

--
-- Name: invalidate_assurance_reference_results(uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.invalidate_assurance_reference_results(p_project_id uuid, p_include_source_changes boolean) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  r record;
  source_snapshot jsonb;
  refs jsonb;
  success jsonb;
  attempt jsonb;
  source_changed boolean;
  reference_changed boolean;
  invalidation_reason text;
  changed boolean;
begin
  for r in
    select id, status, analysis_metadata from public.assurance_reviews
    where project_id = p_project_id and status in ('analyzing', 'findings_ready', 'report_draft', 'approved')
    order by id for update
  loop
    success := r.analysis_metadata->'last_success';
    attempt := r.analysis_metadata->'latest_attempt';
    if success->>'id' is null and not (
      r.status = 'analyzing' and attempt->>'outcome' = 'analyzing'
    ) then continue; end if;
    begin
      source_snapshot := case when p_include_source_changes
        then public.assurance_source_snapshot(p_project_id, r.id) else null end;
      refs := public.assurance_reference_snapshot(p_project_id, r.id);
    exception when others then
      source_snapshot := null;
      refs := null;
    end;
    if source_snapshot is not null and refs is not null and r.status = 'analyzing'
      and attempt->>'outcome' = 'analyzing'
      and coalesce((attempt->>'lease_until')::timestamptz, '-infinity') > clock_timestamp()
      and attempt->>'fingerprint' is not distinct from source_snapshot->>'fingerprint'
      and attempt->>'reference_fingerprint' is not distinct from refs->>'fingerprint' then
      continue;
    end if;
    source_changed := p_include_source_changes and success->>'id' is not null
      and success->>'fingerprint' is not null
      and success->>'fingerprint' is distinct from source_snapshot->>'fingerprint';
    source_changed := source_changed or (p_include_source_changes
      and r.status = 'analyzing' and attempt->>'outcome' = 'analyzing'
      and attempt->>'fingerprint' is not null
      and attempt->>'fingerprint' is distinct from source_snapshot->>'fingerprint');
    reference_changed := success->>'id' is not null and success->>'reference_fingerprint' is not null
      and success->>'reference_fingerprint' is distinct from refs->>'fingerprint';
    reference_changed := reference_changed or (r.status = 'analyzing' and attempt->>'outcome' = 'analyzing'
      and attempt->>'reference_fingerprint' is not null
      and attempt->>'reference_fingerprint' is distinct from refs->>'fingerprint');
    changed := source_changed or reference_changed;
    if not changed then continue; end if;
    invalidation_reason := case when source_changed then 'Selected evidence changed'
      else 'Approved comparison references changed' end;
    update public.assurance_reviews set status = 'evidence_ready', current_step = 'analysis',
      analysis_error = invalidation_reason || '. Run the analysis again.',
      approved_at = null, reviewed_by = null,
      analysis_metadata = analysis_metadata || jsonb_build_object(
        'reference_invalidation', jsonb_build_object(
          'reason', invalidation_reason, 'at', clock_timestamp()
        )
      ) || case when attempt->>'outcome' = 'analyzing' then
        jsonb_build_object('latest_attempt', attempt || jsonb_build_object(
          'outcome', 'invalidated', 'finished_at', clock_timestamp()
        )) else '{}'::jsonb end,
      updated_at = clock_timestamp()
    where id = r.id and project_id = p_project_id;
  end loop;
end;
$$;

--
-- Name: invalidate_assurance_storage_object_change(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.invalidate_assurance_storage_object_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare project_ids uuid[]; project_id uuid;
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if tg_op = 'UPDATE' and
    (to_jsonb(old) - array['last_accessed_at', 'owner', 'owner_id'])
      is not distinct from
    (to_jsonb(new) - array['last_accessed_at', 'owner', 'owner_id']) then return null; end if;
  if tg_op = 'DELETE' then
    select array_agg(distinct d.project_id order by d.project_id) into project_ids
    from public.documents d where d.storage_bucket = old.bucket_id and d.storage_path = old.name;
  elsif tg_op = 'INSERT' then
    select array_agg(distinct d.project_id order by d.project_id) into project_ids
    from public.documents d where d.storage_bucket = new.bucket_id and d.storage_path = new.name;
  else
    select array_agg(distinct d.project_id order by d.project_id) into project_ids
    from public.documents d where (d.storage_bucket = old.bucket_id and d.storage_path = old.name)
      or (d.storage_bucket = new.bucket_id and d.storage_path = new.name);
  end if;
  foreach project_id in array coalesce(project_ids, '{}'::uuid[]) loop
    perform 1 from public.projects where id = project_id for no key update;
    if found then perform public.invalidate_assurance_reference_results(project_id); end if;
  end loop;
  return null;
end;
$$;

--
-- Name: invalidate_progress_rag_rule_results(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.invalidate_progress_rag_rule_results() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform public.invalidate_assurance_reference_results(new.project_id);
  return new;
end;
$$;

--
-- Name: is_org_member(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_org_member(check_organization_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select exists (
    select 1
    from public.project_members pm
    join public.projects p on p.id = pm.project_id
    where p.organization_id = check_organization_id
      and pm.user_id = public.current_app_user_id()
  );
$$;

--
-- Name: is_project_member(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_project_member(check_project_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select exists (
    select 1
    from public.project_members
    where project_id = check_project_id
      and user_id = public.current_app_user_id()
  );
$$;

--
-- Name: lock_assurance_review(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.lock_assurance_review(p_project_id uuid, p_review_id uuid) RETURNS public.assurance_reviews
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare r public.assurance_reviews;
begin
  if public.current_app_user_id() is null or not exists (
    select 1 from public.project_members where project_id = p_project_id
      and user_id = public.current_app_user_id() and role in ('admin', 'pmc_consultant', 'project_manager')
  ) then raise exception 'Your project role cannot manage an assurance review.'; end if;
  select * into r from public.assurance_reviews
    where id = p_review_id and project_id = p_project_id for update;
  if not found then raise exception 'Assurance review was not found in this project.'; end if;
  perform 1 from public.projects where id = p_project_id;
  if not found then raise exception 'Project was not found.'; end if;
  return r;
end;
$$;

--
-- Name: lock_progress_rag_rule_project(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.lock_progress_rag_rule_project() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform 1 from public.projects where id = new.project_id for update;
  if not found then raise exception 'Project was not found.'; end if;
  return new;
end;
$$;

--
-- Name: persist_assurance_observations(uuid, uuid, text, text, text, jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.persist_assurance_observations(p_job_id uuid, p_claim_token uuid, p_source_content_hash text, p_parser_version text, p_contract_version text, p_observations jsonb, p_coverage jsonb) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
declare
  job public.ai_jobs%rowtype;
  stored_hash text;
  observation jsonb;
  coverage_row jsonb;
  saved integer := 0;
begin
  perform public.assert_document_job_owner(p_job_id, p_claim_token);
  select * into job from public.ai_jobs where id = p_job_id;
  if p_source_content_hash is null or p_source_content_hash !~ '^[0-9a-f]{64}$'
    or p_parser_version is null or length(p_parser_version) not between 1 and 100
    or p_contract_version is distinct from 'pmo-assurance-observations/1'
    or jsonb_typeof(p_observations) is distinct from 'array'
    or jsonb_typeof(p_coverage) is distinct from 'array' then
    raise exception 'Assurance observation source version or payload is invalid.';
  end if;
  if jsonb_array_length(p_coverage) <> 4
    or (select count(distinct value->>'domain') from jsonb_array_elements(p_coverage)) <> 4
    or exists (
      select 1 from jsonb_array_elements(p_coverage) row
      where row.value->>'domain' not in ('budget', 'schedule', 'progress', 'risk')
        or row.value->>'state' not in ('processed', 'unprocessed', 'ambiguous_conflicting', 'absent')
        or nullif(row.value->>'total_groups', '') is null
        or nullif(row.value->>'processed_groups', '') is null
    ) then
    raise exception 'Assurance observation source version or coverage payload is invalid.';
  end if;
  select d.content_hash into stored_hash from public.documents d
    where d.id = job.document_id and d.project_id = job.project_id for update;
  if not found or (stored_hash is not null and stored_hash <> p_source_content_hash) then
    raise exception 'Assurance observations do not match the document source version.';
  end if;

  delete from public.assurance_observations
  where project_id = job.project_id and document_id = job.document_id
    and source_content_hash = p_source_content_hash and parser_version = p_parser_version
    and contract_version = p_contract_version;
  delete from public.assurance_observation_coverage
  where project_id = job.project_id and document_id = job.document_id
    and source_content_hash = p_source_content_hash and parser_version = p_parser_version
    and contract_version = p_contract_version;

  for observation in select value from jsonb_array_elements(p_observations)
  loop
    if jsonb_typeof(observation) is distinct from 'object'
      or observation->>'domain' not in ('schedule', 'progress', 'risk')
      or observation->>'observation_type' not in ('milestone', 'progress', 'risk_snapshot', 'risk_register_statement')
      or jsonb_typeof(observation->'observation') is distinct from 'object'
      or nullif(observation->>'evidence_chunk_index', '') is null
      or nullif(observation->>'excerpt', '') is null then
      raise exception 'An assurance observation row is malformed.';
    end if;
    insert into public.assurance_observations (
      project_id, document_id, source_content_hash, parser_version, contract_version,
      domain, observation_type, observation, evidence_chunk_index, excerpt,
      page_number, section_label, source_location
    ) values (
      job.project_id, job.document_id, p_source_content_hash, p_parser_version, p_contract_version,
      observation->>'domain', observation->>'observation_type', observation->'observation',
      (observation->>'evidence_chunk_index')::integer, observation->>'excerpt',
      nullif(observation->>'page_number', '')::integer, observation->>'section_label',
      observation->'source_location'
    );
    saved := saved + 1;
  end loop;

  for coverage_row in select value from jsonb_array_elements(p_coverage)
  loop
    insert into public.assurance_observation_coverage (
      project_id, document_id, source_content_hash, parser_version, contract_version,
      domain, state, total_groups, processed_groups, reason
    ) values (
      job.project_id, job.document_id, p_source_content_hash, p_parser_version, p_contract_version,
      coverage_row->>'domain', coverage_row->>'state',
      (coverage_row->>'total_groups')::integer, (coverage_row->>'processed_groups')::integer,
      left(coverage_row->>'reason', 1500)
    );
  end loop;

  update public.documents set content_hash = coalesce(content_hash, p_source_content_hash),
    assurance_observation_parser_version = p_parser_version,
    assurance_observation_contract_version = p_contract_version,
    updated_at = clock_timestamp()
  where id = job.document_id and project_id = job.project_id;
  return saved;
end;
$_$;

--
-- Name: persist_cost_observations(uuid, uuid, text, text, text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.persist_cost_observations(p_job_id uuid, p_claim_token uuid, p_source_content_hash text, p_parser_version text, p_contract_version text, p_observations jsonb) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
declare
  job public.ai_jobs%rowtype;
  stored_hash text;
  observation jsonb;
  saved integer := 0;
begin
  perform public.assert_document_job_owner(p_job_id, p_claim_token);
  select * into job from public.ai_jobs where id = p_job_id;
  if p_source_content_hash is null or p_source_content_hash !~ '^[0-9a-f]{64}$'
    or p_parser_version is null or length(p_parser_version) not between 1 and 100
    or p_contract_version is distinct from 'pmo-assurance-observations/1'
    or jsonb_typeof(p_observations) is distinct from 'array' then
    raise exception 'Cost observation source version or payload is invalid.';
  end if;
  select d.content_hash into stored_hash from public.documents d
    where d.id = job.document_id and d.project_id = job.project_id for update;
  if not found or (stored_hash is not null and stored_hash <> p_source_content_hash) then
    raise exception 'Cost observations do not match the document source version.';
  end if;

  delete from public.cost_observations
  where project_id = job.project_id and document_id = job.document_id
    and source_content_hash = p_source_content_hash and parser_version = p_parser_version
    and contract_version = p_contract_version;

  for observation in select value from jsonb_array_elements(p_observations)
  loop
    if observation ? 'scope_provenance'
      and observation->'scope_provenance' <> 'null'::jsonb
      and jsonb_typeof(observation->'scope_provenance') is distinct from 'array' then
      raise exception 'Cost observation scope provenance must be an array.';
    end if;
    if jsonb_typeof(observation->'scope_provenance') = 'array' then
      if exists (
        select 1 from jsonb_array_elements(observation->'scope_provenance') as provenance(item)
        where jsonb_typeof(provenance.item) is distinct from 'object'
          or provenance.item->>'kind' is null
          or provenance.item->>'kind' not in ('cited_row_column', 'declared_subject_key', 'declared_subject', 'sheet_title')
          or nullif(provenance.item->>'source_id', '') is null
          or nullif(provenance.item->>'sheet_name', '') is null
          or nullif(provenance.item->>'cell_reference', '') is null
          or nullif(provenance.item->>'excerpt', '') is null
      ) then
        raise exception 'Cost observation scope provenance is invalid.';
      end if;
    end if;
    if nullif(observation->>'scope_source_id', '') is not null then
      if jsonb_typeof(observation->'scope_provenance') is distinct from 'array' then
        raise exception 'Cost observation scope source does not match its declared subject provenance.';
      end if;
      if not exists (
        select 1 from jsonb_array_elements(observation->'scope_provenance') as provenance(item)
        where provenance.item->>'kind' = 'declared_subject'
          and provenance.item->>'source_id' = observation->>'scope_source_id'
      ) then
        raise exception 'Cost observation scope source does not match its declared subject provenance.';
      end if;
    end if;

    insert into public.cost_observations (
      project_id, document_id, measure, source_value, normalized_amount, currency,
      scope_level, scope_label, scope_source_id, scope_provenance, wbs_code,
      wbs_parent_code, wbs_name, scope_description, period_label, as_of_date,
      status_label, evidence_chunk_index, excerpt, page_number, section_label,
      source_location, provider, model, source_content_hash, parser_version,
      contract_version
    ) values (
      job.project_id, job.document_id, observation->>'measure', observation->>'source_value',
      nullif(observation->>'normalized_amount', '')::numeric, observation->>'currency',
      coalesce(nullif(observation->>'scope_level', ''), 'project'), observation->>'scope_label',
      nullif(observation->>'scope_source_id', ''),
      nullif(observation->'scope_provenance', 'null'::jsonb),
      observation->>'wbs_code', observation->>'wbs_parent_code', observation->>'wbs_name',
      observation->>'scope_description', observation->>'period_label',
      nullif(observation->>'as_of_date', '')::date, observation->>'status_label',
      (observation->>'evidence_chunk_index')::integer, observation->>'excerpt',
      nullif(observation->>'page_number', '')::integer, observation->>'section_label',
      observation->'source_location', observation->>'provider', observation->>'model',
      p_source_content_hash, p_parser_version, p_contract_version
    );
    saved := saved + 1;
  end loop;
  return saved;
end;
$_$;

--
-- Name: persist_document_suggestions(uuid, uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.persist_document_suggestions(p_job_id uuid, p_claim_token uuid, p_suggestions jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  job public.ai_jobs%rowtype;
begin
  perform public.assert_document_job_owner(p_job_id, p_claim_token);

  select * into job from public.ai_jobs where id = p_job_id;

  update public.documents
  set
    suggested_document_type = nullif(p_suggestions->>'suggested_document_type', '')::public.document_type,
    suggested_document_date = nullif(p_suggestions->>'suggested_document_date', '')::date,
    detected_reporting_period = nullif(p_suggestions->>'detected_reporting_period', '')::date,
    suggested_workstream = p_suggestions->>'suggested_workstream',
    suggested_evidence_role = p_suggestions->>'suggested_evidence_role',
    classification_confidence = nullif(p_suggestions->>'classification_confidence', '')::numeric,
    classification_reason = p_suggestions->>'classification_reason',
    updated_at = now()
  where id = job.document_id
    and project_id = job.project_id;
end;
$$;

--
-- Name: prepare_archive_upload(uuid, uuid, text, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.prepare_archive_upload(p_project_id uuid, p_submission_id uuid, p_archive_name text, p_storage_path text, p_attempt_id uuid) RETURNS TABLE(submission_id uuid, attempt_id uuid)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_submission public.document_upload_submissions%rowtype;
  v_manifest jsonb;
  v_status text;
  v_current_attempt text;
  v_attempt_id uuid := gen_random_uuid();
  v_cleanup_paths jsonb;
  v_previous_path text;
begin
  if public.current_app_user_id() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to upload evidence for this project.';
  end if;
  if p_submission_id is null or p_archive_name is null or p_storage_path is null then
    raise exception 'Submission, archive name, and storage path are required.';
  end if;
  if split_part(p_storage_path, '/', 1) <> p_project_id::text then
    raise exception 'Storage path does not belong to the target project.';
  end if;

  select * into v_submission
  from public.document_upload_submissions
  where id = p_submission_id
    and project_id = p_project_id
    and created_by = public.current_app_user_id()
  for update;

  if not found then
    raise exception 'Evidence submission was not found in this project.';
  end if;

  v_manifest := case
    when jsonb_typeof(v_submission.archive_manifest) = 'object' then v_submission.archive_manifest
    else '{}'::jsonb
  end;
  v_status := v_manifest->>'status';
  v_current_attempt := v_manifest->>'attemptId';

  if p_attempt_id is not null then
    if v_current_attempt is distinct from p_attempt_id::text then
      raise exception 'This archive upload attempt is no longer current. Start the archive again.';
    end if;
    if coalesce(v_status, 'uploading') not in ('uploading', 'upload_failed') then
      raise exception 'This archive upload attempt is no longer current. Start the archive again.';
    end if;
  else
    if v_current_attempt is not null and v_submission.archive_storage_path = p_storage_path
      and v_status in ('uploading', 'upload_failed') then
      return query select p_submission_id, v_current_attempt::uuid;
      return;
    end if;
    if v_current_attempt is not null
      or v_submission.archive_storage_path is not null
      or coalesce(v_status, 'uploading') in ('processing', 'retry_required', 'cleanup_pending', 'complete', 'superseded') then
      raise exception 'This archive submission is already in use. Start a new archive upload.';
    end if;
  end if;

  select coalesce(jsonb_agg(candidate.path), '[]'::jsonb)
  into v_cleanup_paths
  from (
    select value as path
    from jsonb_array_elements_text(coalesce(v_manifest->'cleanupPaths', '[]'::jsonb))
  ) as candidate
  where candidate.path like p_project_id::text || '/%';

  v_previous_path := v_submission.archive_storage_path;
  if v_previous_path is not null
    and v_previous_path <> p_storage_path
    and v_previous_path like p_project_id::text || '/%'
    and not (v_cleanup_paths ? v_previous_path) then
    v_cleanup_paths := v_cleanup_paths || to_jsonb(v_previous_path);
  end if;

  v_manifest := v_manifest || jsonb_build_object(
    'status', 'uploading',
    'attemptId', v_attempt_id,
    'cleanupPaths', v_cleanup_paths
  );

  update public.document_upload_submissions
  set
    archive_name = p_archive_name,
    archive_storage_path = p_storage_path,
    archive_manifest = v_manifest
  where id = p_submission_id;

  return query select p_submission_id, v_attempt_id;
end;
$$;

--
-- Name: prepare_document_upload(uuid, uuid, uuid, text, uuid, text, text, bigint, text, text, text, date, date, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.prepare_document_upload(p_project_id uuid, p_submission_id uuid, p_document_id uuid, p_storage_path text, p_attempt_id uuid, p_title text, p_file_name text, p_file_size bigint, p_mime_type text, p_document_type text, p_document_type_hint text, p_document_date date, p_reporting_period date, p_workstream text) RETURNS TABLE(document_id uuid, attempt_id uuid, created boolean, previous_storage_path text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_attempt_id uuid := case when p_document_id is null then coalesce(p_attempt_id, gen_random_uuid())
    else gen_random_uuid() end;
  v_document_id uuid;
  v_created boolean := false;
  v_previous_storage_path text;
begin
  if public.current_app_user_id() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to upload evidence for this project.';
  end if;
  if p_project_id is null or p_submission_id is null or p_storage_path is null or p_file_name is null then
    raise exception 'Project, submission, file name, and storage path are required.';
  end if;
  if split_part(p_storage_path, '/', 1) <> p_project_id::text then
    raise exception 'Storage path does not belong to the target project.';
  end if;
  if not exists (
    select 1
    from public.document_upload_submissions
    where id = p_submission_id
      and project_id = p_project_id
      and created_by = public.current_app_user_id()
  ) then
    raise exception 'Evidence submission was not found in this project.';
  end if;

  if p_document_id is null then
    insert into public.documents (
      id,
      project_id,
      uploader_id,
      submission_id,
      upload_attempt_id,
      document_type,
      document_type_hint,
      title,
      file_name,
      file_size,
      mime_type,
      storage_path,
      document_date_hint,
      reporting_period_hint,
      workstream_hint,
      processing_status
    ) values (
      v_attempt_id,
      p_project_id,
      public.current_app_user_id(),
      p_submission_id,
      v_attempt_id,
      coalesce(nullif(p_document_type, ''), 'unknown')::public.document_type,
      nullif(p_document_type_hint, '')::public.document_type,
      coalesce(nullif(p_title, ''), p_file_name),
      p_file_name,
      p_file_size,
      p_mime_type,
      p_storage_path,
      p_document_date,
      p_reporting_period,
      p_workstream,
      'uploaded'::public.document_processing_status
    ) on conflict do nothing
    returning id into v_document_id;
    v_created := found;
    if not v_created then
      select id into v_document_id from public.documents
      where project_id = p_project_id and uploader_id = public.current_app_user_id()
        and submission_id = p_submission_id and upload_attempt_id = v_attempt_id
        and storage_path = p_storage_path and file_name = p_file_name and file_size = p_file_size;
      if not found then
        raise exception 'This upload attempt is no longer current. Start the file again.';
      end if;
    end if;
  else
    select storage_path into v_previous_storage_path
    from public.documents
    where id = p_document_id
      and project_id = p_project_id
    for update;

    update public.documents
    set
      storage_path = p_storage_path,
      upload_attempt_id = v_attempt_id,
      title = coalesce(nullif(p_title, ''), title),
      file_name = p_file_name,
      file_size = p_file_size,
      mime_type = p_mime_type,
      document_type = coalesce(nullif(p_document_type, ''), 'unknown')::public.document_type,
      document_type_hint = nullif(p_document_type_hint, '')::public.document_type,
      document_date_hint = p_document_date,
      reporting_period_hint = p_reporting_period,
      workstream_hint = p_workstream,
      submission_id = p_submission_id,
      processing_status = 'uploaded'::public.document_processing_status,
      processing_error = null,
      content_hash = null,
      updated_at = now()
    where id = p_document_id
      and project_id = p_project_id
      and submission_id = p_submission_id
      and uploader_id = public.current_app_user_id()
      and processing_status in ('uploaded', 'failed')
      and content_hash is null
      and not exists (
        select 1
        from public.ai_jobs
        where ai_jobs.document_id = documents.id
          and ai_jobs.job_type = 'parse_document'
          and ai_jobs.status in ('queued', 'processing')
      )
      and upload_attempt_id is not distinct from p_attempt_id
    returning id into v_document_id;

    if v_document_id is null then
      raise exception 'This upload attempt is no longer current. Start the file again.';
    end if;
  end if;

  return query select
    v_document_id,
    v_attempt_id,
    v_created,
    case when v_previous_storage_path is distinct from p_storage_path then v_previous_storage_path else null end;
end;
$$;

--
-- Name: publish_assurance_assessment_snapshot(uuid, uuid, bigint, jsonb, jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.publish_assurance_assessment_snapshot(p_job_id uuid, p_claim_token uuid, p_generation bigint, p_findings jsonb, p_actions jsonb DEFAULT '[]'::jsonb, p_metadata jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  job public.assurance_assessment_jobs%rowtype;
  evidence jsonb;
  snapshot_id uuid := gen_random_uuid();
  snapshot_status text;
  domains_present integer;
  coverage_complete boolean;
  pending_generation boolean;
begin
  if p_job_id is null or p_claim_token is null or p_generation is null then
    raise exception 'A job, its claim token, and its generation are required.';
  end if;
  if jsonb_typeof(p_findings) is distinct from 'array' then
    raise exception 'Assessment findings must be an array.';
  end if;
  if jsonb_typeof(coalesce(p_actions, '[]'::jsonb)) is distinct from 'array'
    or jsonb_typeof(coalesce(p_metadata, '{}'::jsonb)) is distinct from 'object' then
    raise exception 'Assessment actions and metadata have an unsupported shape.';
  end if;

  select * into job from public.assurance_assessment_jobs where id = p_job_id for update;
  if not found then
    raise exception 'Assessment job was not found.';
  end if;
  if job.claim_token is null or job.claim_token <> p_claim_token or job.status <> 'processing' then
    raise exception 'Assessment publication rejected: this attempt lost ownership of the job.';
  end if;
  if job.lease_expires_at is null or job.lease_expires_at < now() then
    raise exception 'Assessment publication rejected: the attempt lease has expired.';
  end if;

  pending_generation := job.generation > p_generation;
  if pending_generation then
    update public.assurance_assessment_jobs
    set status = 'queued', claim_token = null, claimed_at = null, lease_expires_at = null,
        available_at = now(), last_error = null, updated_at = now()
    where id = job.id;
    return jsonb_build_object('status', 'requeued', 'reason', 'input_changed',
      'job_id', job.id, 'generation', job.generation);
  end if;

  evidence := public.assurance_assessment_evidence(job.project_id, job.cutoff);
  if evidence->>'fingerprint' is distinct from job.claimed_fingerprint then
    -- Evidence changed during the run: republish from the new input instead of
    -- recording a result that no longer matches what was assessed.
    update public.assurance_assessment_jobs
    set status = 'queued', claim_token = null, claimed_at = null, lease_expires_at = null,
        available_at = now(), last_error = null, updated_at = now()
    where id = job.id;
    return jsonb_build_object('status', 'requeued', 'reason', 'evidence_changed',
      'job_id', job.id, 'generation', job.generation);
  end if;

  select count(distinct value->>'domain') into domains_present
  from jsonb_array_elements(p_findings) as finding(value)
  where value->>'domain' in ('budget', 'schedule', 'risk');
  if jsonb_array_length(p_findings) <> 3 or domains_present <> 3 then
    raise exception 'Publish Budget, Schedule, and Risk exactly once.';
  end if;

  -- complete = every domain finding stands on processed coverage for every
  -- source and no domain was downgraded to a coverage gap. Anything else is
  -- published as partial so an incomplete result is never shown as complete.
  coverage_complete := not exists (
    select 1
    from jsonb_array_elements(evidence->'sources') as evidence_source(value)
    cross join unnest(array['budget', 'schedule', 'progress', 'risk']::text[]) as domain(name)
    left join lateral (
      select coverage_row as row
      from jsonb_array_elements(value->'assurance_observation_coverage')
        as coverage_entry(coverage_row)
      where coverage_row->>'domain' = name
    ) coverage on true
    where value->'assurance_observation_coverage' is null
      or coverage.row is null
      or coverage.row->>'state' <> 'processed'
  );
  snapshot_status := case
    when coverage_complete
      and not exists (
        select 1
        from jsonb_array_elements(coalesce(evidence->'gaps', '[]'::jsonb)) as blocking_gap(entry)
        where coalesce(blocking_gap.entry->>'reason', '') not in
          ('evidence_role_supporting', 'superseded_by_newer_confirmed_period')
          and not (
            blocking_gap.entry->>'reason' = 'reporting_period_not_confirmed'
            and blocking_gap.entry->>'role' = 'supporting'
          ))
      and not exists (
        select 1 from jsonb_array_elements(p_findings) as finding(value)
        where value->>'condition' = 'more_evidence_required')
    then 'complete'
    else 'partial'
  end;

  update public.assurance_assessment_snapshots
  set superseded_at = now(), superseded_by = snapshot_id
  where project_id = job.project_id and cutoff = job.cutoff and superseded_at is null;

  insert into public.assurance_assessment_snapshots (
    id, project_id, cutoff, generation, status, job_id, attempt_id, fingerprint,
    reference_fingerprint, source_versions, evidence_gaps, coverage, findings, actions, metadata
  ) values (
    snapshot_id, job.project_id, job.cutoff, p_generation, snapshot_status, job.id, p_claim_token,
    evidence->>'fingerprint', job.claimed_reference_fingerprint,
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'document_id', value->>'document_id', 'role', value->>'role',
        'period', value->>'period', 'processing_status', value->>'processing_status',
        'content_hash', value->'source_version'->>'content_hash',
        'parser_version', value->'source_version'->>'parser_version',
        'contract_version', value->'source_version'->>'contract_version')
        order by value->>'role', value->>'document_id')
      from jsonb_array_elements(evidence->'sources') as evidence_source(value)), '[]'::jsonb),
    coalesce(evidence->'gaps', '[]'::jsonb),
    coalesce(p_metadata->'coverage', '{}'::jsonb),
    p_findings, coalesce(p_actions, '[]'::jsonb),
    coalesce(p_metadata, '{}'::jsonb) || jsonb_build_object(
      'cutoff', job.cutoff, 'generation', p_generation,
      'published_status', snapshot_status, 'coverage_complete', coverage_complete,
      'source_count', jsonb_array_length(evidence->'sources'),
      'attempt_count', job.attempt_count, 'enqueue_reason', job.reason)
  );

  update public.assurance_assessment_jobs
  set published_generation = p_generation,
      -- If input changed while this run was publishing, the newer generation
      -- stays queued so the update is never lost.
      status = case when generation > p_generation then 'queued' else 'succeeded' end,
      claim_token = null, claimed_at = null, lease_expires_at = null,
      available_at = case when generation > p_generation then now() else available_at end,
      last_error = null, updated_at = now()
  where id = job.id;

  return jsonb_build_object(
    'status', 'published', 'job_id', job.id, 'snapshot_id', snapshot_id,
    'snapshot_status', snapshot_status, 'generation', p_generation,
    'pending_generation', job.generation);
end;
$$;

--
-- Name: queue_document_parse_job(uuid, uuid, text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.queue_document_parse_job(p_project_id uuid, p_document_id uuid, p_source text, p_job_metadata jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  document_row public.documents%rowtype;
  active_job_id uuid;
  latest_job_id uuid;
  latest_status text;
  recorded_upload_path text;
  new_job_id uuid;
begin
  if p_project_id is null or p_document_id is null then
    raise exception 'Project and document are required to queue processing.';
  end if;

  if public.current_app_user_id() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to queue document processing for this project.';
  end if;

  select * into document_row
  from public.documents
  where id = p_document_id
    and project_id = p_project_id
  for update;

  if not found then
    raise exception 'Document was not found in this project.';
  end if;

  -- An active job always wins: concurrent or repeated finalization observes it
  -- instead of queueing a duplicate.
  select id into active_job_id
  from public.ai_jobs
  where ai_jobs.document_id = document_row.id
    and job_type = 'parse_document'
    and status in ('queued', 'processing')
  order by created_at desc
  limit 1;

  if active_job_id is not null then
    return jsonb_build_object('job_id', active_job_id, 'queued', false);
  end if;

  -- Terminal history: replay only when the document's CURRENT upload identity
  -- matches the identity the latest job was created for. A re-upload swaps in
  -- a new storage path (and content hash) at prepare/finalize, so a mismatch
  -- is a genuine new upload that must receive a fresh claimable job.
  select id, status::text, metadata->>'upload_storage_path'
  into latest_job_id, latest_status, recorded_upload_path
  from public.ai_jobs
  where ai_jobs.document_id = document_row.id
    and job_type = 'parse_document'
  order by created_at desc
  limit 1;

  if latest_job_id is not null
    and latest_status in ('completed', 'needs_review', 'failed', 'cancelled')
    and coalesce(recorded_upload_path, '') = coalesce(document_row.storage_path, '') then
    return jsonb_build_object('job_id', latest_job_id, 'queued', false);
  end if;

  insert into public.ai_jobs (
    project_id,
    document_id,
    job_type,
    status,
    metadata
  ) values (
    p_project_id,
    document_row.id,
    'parse_document',
    'queued',
    coalesce(p_job_metadata, '{}'::jsonb)
      || jsonb_build_object(
        'source', coalesce(p_source, 'upload'),
        'upload_storage_path', document_row.storage_path,
        'upload_content_hash', document_row.content_hash
      )
  )
  returning id into new_job_id;

  update public.documents
  set
    processing_status = 'queued',
    processing_error = null,
    updated_at = now()
  where id = document_row.id;

  return jsonb_build_object('job_id', new_job_id, 'queued', true);
end;
$$;

--
-- Name: record_assessment_failure(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.record_assessment_failure(p_job_id uuid, p_error text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  failed_job public.assurance_assessment_jobs%rowtype;
begin
  select * into failed_job from public.assurance_assessment_jobs where id = p_job_id;
  if not found then
    return;
  end if;
  if exists (
    select 1 from public.assurance_assessment_snapshots s
    where s.project_id = failed_job.project_id and s.cutoff = failed_job.cutoff
      and s.superseded_at is null
  ) then
    update public.assurance_assessment_snapshots
    set status = 'stale',
        metadata = metadata || jsonb_build_object(
          'failed_at', now(), 'failure', left(coalesce(p_error, 'Assessment failed.'), 1000))
    where project_id = failed_job.project_id and cutoff = failed_job.cutoff
      and superseded_at is null and status in ('partial', 'complete');
  else
    insert into public.assurance_assessment_snapshots (
      project_id, cutoff, generation, status, job_id, attempt_id, fingerprint,
      reference_fingerprint, metadata
    ) values (
      failed_job.project_id, failed_job.cutoff, failed_job.generation, 'failed', failed_job.id,
      coalesce(failed_job.claim_token, gen_random_uuid()),
      encode(sha256(convert_to('failed:' || failed_job.id::text, 'UTF8')), 'hex'),
      failed_job.claimed_reference_fingerprint,
      jsonb_build_object('failure', left(coalesce(p_error, 'Assessment failed.'), 1000),
        'failed_at', now())
    )
    on conflict (project_id, cutoff, generation) do nothing;
  end if;
end;
$$;

--
-- Name: recover_expired_assurance_assessment_jobs(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.recover_expired_assurance_assessment_jobs() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  expired public.assurance_assessment_jobs%rowtype;
  recovered integer := 0;
begin
  for expired in
    select * from public.assurance_assessment_jobs j
    where j.status = 'processing'
      and coalesce(j.lease_expires_at, j.claimed_at + interval '10 minutes') < now()
    for update skip locked
  loop
    if expired.attempt_count < expired.max_attempts then
      update public.assurance_assessment_jobs
      set status = 'queued', claim_token = null, claimed_at = null, lease_expires_at = null,
          available_at = now() + (least(expired.attempt_count, 6) * interval '2 minutes'),
          last_error = 'Assessment attempt lease expired before completion.',
          updated_at = now()
      where id = expired.id;
    else
      update public.assurance_assessment_jobs
      set status = 'failed', claim_token = null, claimed_at = null, lease_expires_at = null,
          last_error = 'Assessment attempt lease expired and the retry limit was reached.',
          updated_at = now()
      where id = expired.id;
      perform public.record_assessment_failure(expired.id,
        'Assessment attempt lease expired and the retry limit was reached.');
    end if;
    recovered := recovered + 1;
  end loop;
  return recovered;
end;
$$;

--
-- Name: remove_assurance_mapping(uuid, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.remove_assurance_mapping(p_project_id uuid, p_mapping_kind text, p_mapping_id uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  table_name text;
  updated_id uuid;
  already_removed boolean;
begin
  if public.current_app_user_id() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Your project role cannot remove an assurance mapping.';
  end if;
  table_name := case p_mapping_kind
    when 'wbs' then 'wbs_mappings'
    when 'milestone' then 'milestone_mappings'
    when 'risk_identity' then 'risk_identity_mappings'
    when 'risk_scale' then 'risk_scale_mappings'
    else null end;
  if table_name is null then raise exception 'Invalid mapping kind.'; end if;
  perform 1 from public.projects where id = p_project_id for update;
  if not found then raise exception 'Project was not found.'; end if;
  execute format(
    'update public.%I set state = ''superseded'', superseded_at = clock_timestamp(), superseded_by = $3 ' ||
    'where project_id = $1 and id = $2 and state = ''accepted'' returning id', table_name
  ) into updated_id using p_project_id, p_mapping_id, public.current_app_user_id();
  if updated_id is null then
    execute format(
      'select exists (select 1 from public.%I where project_id = $1 and id = $2 and state = ''superseded'')',
      table_name
    ) into already_removed using p_project_id, p_mapping_id;
    if already_removed then return false; end if;
    raise exception 'Accepted mapping was not found in this project.';
  end if;
  perform public.invalidate_assurance_reference_results(p_project_id);
  return true;
end;
$_$;

--
-- Name: replace_archive_submission(uuid, uuid, text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.replace_archive_submission(p_project_id uuid, p_submission_id uuid, p_expected_storage_path text, p_expected_fingerprint text, p_archive_name text, p_new_storage_path text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_submission public.document_upload_submissions%rowtype;
  v_manifest jsonb;
  v_previous_path text;
  v_remaining_paths jsonb;
  v_status text;
  v_replacement_id uuid;
begin
  if public.current_app_user_id() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to upload evidence for this project.';
  end if;
  if p_new_storage_path is null or split_part(p_new_storage_path, '/', 1) <> p_project_id::text then
    raise exception 'Storage path does not belong to the target project.';
  end if;

  select * into v_submission
  from public.document_upload_submissions
  where id = p_submission_id
    and project_id = p_project_id
    and created_by = public.current_app_user_id()
  for update;

  if not found then
    raise exception 'Evidence submission was not found in this project.';
  end if;
  if v_submission.archive_storage_path is distinct from p_expected_storage_path then
    raise exception 'This archive upload attempt is no longer current.';
  end if;

  v_manifest := case
    when jsonb_typeof(v_submission.archive_manifest) = 'object' then v_submission.archive_manifest
    else null
  end;
  if v_manifest is null or (v_manifest->>'fingerprint') is distinct from p_expected_fingerprint then
    raise exception 'This archive changed after it was prepared. Start the archive again.';
  end if;
  v_status := coalesce(v_manifest->>'status', 'uploading');
  if v_status not in ('uploading', 'upload_failed') then
    raise exception 'This archive import already started.';
  end if;

  v_previous_path := case
    when jsonb_typeof(v_manifest->'cleanupPaths') = 'array'
      and jsonb_array_length(v_manifest->'cleanupPaths') > 0
      then nullif(v_manifest->'cleanupPaths'->>(jsonb_array_length(v_manifest->'cleanupPaths') - 1), '')
    else null
  end;
  select coalesce(jsonb_agg(candidate.path), '[]'::jsonb)
  into v_remaining_paths
  from (
    select value as path
    from jsonb_array_elements_text(coalesce(v_manifest->'cleanupPaths', '[]'::jsonb))
  ) as candidate
  where candidate.path is distinct from v_previous_path
    and candidate.path like p_project_id::text || '/%';

  insert into public.document_upload_submissions (project_id, created_by, batch_id)
  values (p_project_id, public.current_app_user_id(), v_submission.batch_id)
  returning id into v_replacement_id;

  update public.document_upload_submissions
  set
    archive_name = p_archive_name,
    archive_storage_path = p_new_storage_path,
    archive_manifest = null
  where id = v_replacement_id;

  update public.document_upload_submissions
  set
    archive_storage_path = v_previous_path,
    archive_manifest = v_manifest
      || jsonb_build_object('status', 'superseded', 'cleanupPaths', v_remaining_paths)
  where id = p_submission_id;

  return v_replacement_id;
end;
$$;

--
-- Name: replace_assurance_mapping(uuid, text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.replace_assurance_mapping(p_project_id uuid, p_mapping_kind text, p_source_label text, p_canonical_label text, p_note text DEFAULT NULL::text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  table_name text;
  new_id uuid;
  active_id uuid;
  active_canonical text;
  active_note text;
begin
  if public.current_app_user_id() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Your project role cannot approve an assurance mapping.';
  end if;
  table_name := case p_mapping_kind
    when 'wbs' then 'wbs_mappings'
    when 'milestone' then 'milestone_mappings'
    when 'risk_identity' then 'risk_identity_mappings'
    when 'risk_scale' then 'risk_scale_mappings'
    else null end;
  if table_name is null then raise exception 'Invalid mapping kind.'; end if;
  if p_source_label is null or p_canonical_label is null
    or length(p_source_label) not between 1 and 500 or length(p_canonical_label) not between 1 and 500
    or p_source_label = p_canonical_label or length(coalesce(p_note, '')) > 1000 then
    raise exception 'Provide distinct source and canonical labels and a note of at most 1000 characters.';
  end if;
  perform 1 from public.projects where id = p_project_id for update;
  if not found then raise exception 'Project was not found.'; end if;

  execute format(
    'select id, canonical_label, note from public.%I ' ||
    'where project_id = $1 and source_label = $2 and state = ''accepted'' for update',
    table_name
  ) into active_id, active_canonical, active_note using p_project_id, p_source_label;
  if active_id is not null and active_canonical = p_canonical_label
    and active_note is not distinct from nullif(btrim(p_note), '') then
    return active_id;
  end if;

  execute format(
    'update public.%I set state = ''superseded'', superseded_at = clock_timestamp(), superseded_by = $3 ' ||
    'where project_id = $1 and source_label = $2 and state = ''accepted''', table_name
  ) using p_project_id, p_source_label, public.current_app_user_id();
  execute format(
    'insert into public.%I (project_id, source_label, canonical_label, state, proposed_by_model, note, created_by, accepted_by, accepted_at) ' ||
    'values ($1, $2, $3, ''accepted'', false, $4, $5, $5, clock_timestamp()) returning id', table_name
  ) into new_id using p_project_id, p_source_label, p_canonical_label, nullif(btrim(p_note), ''), public.current_app_user_id();
  perform public.invalidate_assurance_reference_results(p_project_id);
  return new_id;
end;
$_$;

--
-- Name: retry_document_job(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.retry_document_job(retry_project_id uuid, retry_document_id uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  new_job_id uuid;
  document_status public.document_processing_status;
begin
  perform 1
  from public.project_members
  where project_id = retry_project_id
    and user_id = public.current_app_user_id()
    and role in ('admin', 'pmc_consultant', 'project_manager')
  for share;
  if not found then
    raise exception 'Not authorized to retry document processing.';
  end if;

  select processing_status into document_status
  from public.documents
  where id = retry_document_id
    and project_id = retry_project_id
  for update;
  if not found then
    raise exception 'Document was not found in this project.';
  end if;

  if document_status in ('queued', 'processing') then
    raise exception 'A queued or processing document cannot be replaced by a manual retry.';
  end if;

  if exists (
    select 1
    from public.ai_jobs
    where project_id = retry_project_id
      and document_id = retry_document_id
      and job_type = 'parse_document'
      and status in ('queued', 'processing')
  ) then
    raise exception 'A queued or processing attempt cannot be replaced by a failed-document retry.';
  end if;

  -- Discard the published and partial outputs of every terminal parse job
  -- this existing manual retry replaces, then mint a fresh queued job.
  perform public.discard_document_job_results(replaced.id)
  from public.ai_jobs as replaced
  where replaced.project_id = retry_project_id
    and replaced.document_id = retry_document_id
    and replaced.job_type = 'parse_document'
    and replaced.status in ('queued', 'processing', 'completed', 'failed');

  update public.ai_jobs
  set
    status = 'cancelled',
    error_code = 'superseded_by_manual_retry',
    error_message = 'This attempt was replaced by a manual retry.',
    claim_token = null,
    claimed_at = null,
    lease_expires_at = null,
    completed_at = now(),
    updated_at = now()
  where project_id = retry_project_id
    and document_id = retry_document_id
    and job_type = 'parse_document'
    and status in ('queued', 'processing');

  insert into public.ai_jobs (
    project_id,
    document_id,
    job_type,
    status,
    metadata
  )
  values (
    retry_project_id,
    retry_document_id,
    'parse_document',
    'queued',
    jsonb_build_object('source', 'manual_retry', 'requested_at', now())
  )
  returning id into new_job_id;

  update public.documents
  set
    processing_status = 'queued',
    processing_error = null,
    updated_at = now()
  where id = retry_document_id
    and project_id = retry_project_id;

  return new_job_id;
end;
$$;

--
-- Name: retry_document_job_attempt(uuid, uuid, uuid, uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.retry_document_job_attempt(retry_job_id uuid, retry_project_id uuid, retry_document_id uuid, retry_claim_token uuid, retry_error_code text, retry_error_message text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  job public.ai_jobs%rowtype;
  retry_at timestamptz;
begin
  select * into job
  from public.ai_jobs
  where id = retry_job_id
    and project_id = retry_project_id
    and document_id = retry_document_id
    and job_type = 'parse_document'
    and status = 'processing'
  for update;

  if not found then
    return null;
  end if;

  if job.claim_token is null or job.claim_token <> retry_claim_token then
    return null;
  end if;

  if job.lease_expires_at is null or job.lease_expires_at < now() then
    return null;
  end if;

  if not exists (
    select 1 from public.documents
    where id = retry_document_id and project_id = retry_project_id
      and processing_status = 'processing'
    for update
  ) then
    return null;
  end if;

  if job.attempt_count >= job.max_attempts then
    update public.ai_jobs
    set status = 'failed', error_code = 'retry_limit_exceeded',
        error_message = left(retry_error_message, 1000),
        claim_token = null, claimed_at = null, lease_expires_at = null,
        completed_at = now(), updated_at = now()
    where id = job.id;
    update public.documents
    set processing_status = 'failed',
        processing_error = left(retry_error_message, 1000), updated_at = now()
    where id = retry_document_id and project_id = retry_project_id
      and processing_status = 'processing';
    return 'failed';
  end if;

  perform public.discard_document_job_results(job.id);

  retry_at := now() + least(300, 15 * power(2, greatest(job.attempt_count - 1, 0))) * interval '1 second';
  update public.ai_jobs
  set status = 'queued', error_code = left(retry_error_code, 100),
      error_message = left(retry_error_message, 1000), available_at = retry_at,
      claim_token = null, claimed_at = null, lease_expires_at = null, updated_at = now()
  where id = job.id;
  update public.documents
  set processing_status = 'queued', processing_error = left(retry_error_message, 1000), updated_at = now()
  where id = retry_document_id and project_id = retry_project_id
    and processing_status = 'processing';
  return 'queued';
end;
$$;

--
-- Name: retry_expired_document_job(uuid, uuid, uuid, uuid, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.retry_expired_document_job(retry_project_id uuid, retry_document_id uuid, expected_job_id uuid, expected_claim_token uuid, expected_lease_expires_at timestamp with time zone) RETURNS public.document_processing_status
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  current_job public.ai_jobs%rowtype;
  document_status public.document_processing_status;
  latest_job_id uuid;
  checked_at timestamptz;
  retry_error_message text;
  result_status public.document_processing_status;
begin
  perform 1
  from public.project_members
  where project_id = retry_project_id
    and user_id = public.current_app_user_id()
    and role in ('admin', 'pmc_consultant', 'project_manager')
  for share;
  if not found then
    raise exception 'Not authorized to retry document processing.';
  end if;
  if retry_project_id is null
    or retry_document_id is null
    or expected_job_id is null
    or expected_claim_token is null
    or expected_lease_expires_at is null then
    raise exception 'Expired lease retry requires the expected job, claim, and lease.';
  end if;

  select * into current_job
  from public.ai_jobs
  where id = expected_job_id
    and project_id = retry_project_id
    and document_id = retry_document_id
    and job_type = 'parse_document'
  for update;
  if not found then
    raise exception 'Expired lease retry rejected: the expected attempt is no longer current.';
  end if;
  if current_job.status <> 'processing'
    or current_job.claim_token is distinct from expected_claim_token
    or current_job.lease_expires_at is distinct from expected_lease_expires_at then
    raise exception 'Expired lease retry rejected: the expected attempt is no longer current.';
  end if;

  if exists (
    select 1
    from public.ai_jobs
    where project_id = retry_project_id
      and document_id = retry_document_id
      and job_type = 'parse_document'
      and id <> expected_job_id
      and status in ('queued', 'processing')
  ) then
    raise exception 'Expired lease retry rejected: another attempt is queued or processing.';
  end if;


  select processing_status into document_status
  from public.documents
  where id = retry_document_id
    and project_id = retry_project_id
  for update;
  if not found then
    raise exception 'Document was not found in this project.';
  end if;
  if document_status <> 'processing' then
    raise exception 'Expired lease retry rejected: the document is no longer processing.';
  end if;

  select id into latest_job_id
  from public.ai_jobs
  where project_id = retry_project_id
    and document_id = retry_document_id
    and job_type = 'parse_document'
  order by created_at desc, id desc
  limit 1;
  if latest_job_id is distinct from expected_job_id then
    raise exception 'Expired lease retry rejected: a newer attempt exists.';
  end if;


  checked_at := clock_timestamp();
  if current_job.lease_expires_at >= checked_at then
    raise exception 'Expired lease retry rejected: the expected lease has not expired.';
  end if;

  if current_job.attempt_count < current_job.max_attempts then
    retry_error_message := 'A project manager requeued this job after its recorded lease expired; this does not prove the worker stopped.';
    result_status := 'queued';
    update public.ai_jobs
    set status = result_status,
      error_code = 'manual_expired_lease_requeue',
      error_message = retry_error_message,
      claim_token = null,
      claimed_at = null,
      lease_expires_at = null,
      available_at = checked_at,
      completed_at = null,
      updated_at = checked_at
    where id = expected_job_id;
  else
    retry_error_message := 'The configured attempt limit was reached; the expired attempt was marked failed.';
    result_status := 'failed';
    update public.ai_jobs
    set status = result_status,
      error_code = 'retry_limit_exceeded',
      error_message = retry_error_message,
      claim_token = null,
      claimed_at = null,
      lease_expires_at = null,
      completed_at = checked_at,
      updated_at = checked_at
    where id = expected_job_id;
  end if;

  update public.documents
  set processing_status = result_status,
    processing_error = retry_error_message,
    updated_at = checked_at
  where id = retry_document_id
    and project_id = retry_project_id;

  return result_status;
end;
$$;

--
-- Name: save_archive_manifest(uuid, uuid, uuid, jsonb, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_archive_manifest(p_project_id uuid, p_submission_id uuid, p_attempt_token uuid, p_manifest jsonb, p_release_claim boolean DEFAULT false) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if public.current_app_user_id() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Not authorized to upload evidence for this project.';
  end if;

  update public.document_upload_submissions
  set archive_manifest = p_manifest || jsonb_build_object(
    'attemptId', archive_manifest->'attemptId',
    'attemptToken', case when p_release_claim then null else p_attempt_token end,
    'claimStartedAt', case when p_release_claim then null else clock_timestamp() end
  )
  where id = p_submission_id
    and project_id = p_project_id
    and created_by = public.current_app_user_id()
    and (archive_manifest->>'attemptToken') = p_attempt_token::text;

  return found;
end;
$$;

--
-- Name: save_assurance_evidence(uuid, uuid, uuid[], uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_assurance_evidence(p_project_id uuid, p_review_id uuid, p_baseline_ids uuid[], p_current_ids uuid[]) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare r public.assurance_reviews; s jsonb; refs jsonb; b uuid[]; c uuid[]; same_selection boolean;
begin
  r := public.lock_assurance_review(p_project_id, p_review_id);
  select array_agg(distinct x order by x) into b from unnest(p_baseline_ids) x where x is not null;
  select array_agg(distinct x order by x) into c from unnest(p_current_ids) x where x is not null;
  if coalesce(cardinality(b),0) = 0 or coalesce(cardinality(c),0) = 0 or b && c
    then raise exception 'Choose distinct baseline and current evidence.'; end if;
  if (select count(*) from public.documents where project_id = p_project_id
    and id = any(b || c) and processing_status in ('completed', 'needs_review')) <> cardinality(b || c)
    then raise exception 'Selected documents must be fully processed and belong to this project.'; end if;
  if exists (
    select 1 from public.documents d
    where d.project_id = p_project_id and d.id = any(b || c)
      and d.processing_status = 'needs_review'
      and not exists (
        select 1 from public.assurance_observation_coverage cov
        where cov.project_id = p_project_id and cov.document_id = d.id
          and cov.source_content_hash = d.content_hash
          and cov.parser_version = d.assurance_observation_parser_version
          and cov.contract_version = d.assurance_observation_contract_version
      )
  ) then raise exception 'A needs-review document is selectable only with observation coverage for its current source version.'; end if;
  same_selection := (select coalesce(array_agg(document_id order by document_id)
    filter (where evidence_role = 'baseline'), '{}'::uuid[]) = b
    and coalesce(array_agg(document_id order by document_id)
    filter (where evidence_role = 'current'), '{}'::uuid[]) = c
    from public.assurance_review_documents where project_id = p_project_id and review_id = p_review_id);
  if not same_selection then
    delete from public.assurance_review_documents where project_id = p_project_id and review_id = p_review_id;
    insert into public.assurance_review_documents(project_id, review_id, document_id, evidence_role, added_by)
      select p_project_id, p_review_id, x, 'baseline', public.current_app_user_id() from unnest(b) x
      union all select p_project_id, p_review_id, x, 'current', public.current_app_user_id() from unnest(c) x;
  end if;
  s := public.assurance_source_snapshot(p_project_id, p_review_id);
  refs := public.assurance_reference_snapshot(p_project_id, p_review_id);
  if same_selection and s->>'fingerprint' = coalesce(r.analysis_metadata->>'selection_fingerprint',
    r.analysis_metadata->'last_success'->>'fingerprint')
    and refs->>'fingerprint' = coalesce(r.analysis_metadata->>'selection_reference_fingerprint',
      r.analysis_metadata->'last_success'->>'reference_fingerprint') then return false; end if;
  update public.assurance_reviews set status = 'evidence_ready', current_step = 'analysis',
    analysis_error = null, approved_at = null, reviewed_by = null,
    analysis_metadata = analysis_metadata || jsonb_build_object(
      'selection_fingerprint', s->>'fingerprint',
      'selection_reference_fingerprint', refs->>'fingerprint',
      'selection_reference_versions', refs->'versions'
    ) || case when analysis_metadata->'latest_attempt'->>'outcome' = 'analyzing' then
      jsonb_build_object('latest_attempt', analysis_metadata->'latest_attempt' ||
        jsonb_build_object('outcome','invalidated','finished_at',clock_timestamp()))
      else '{}'::jsonb end,
    updated_at = clock_timestamp() where id = p_review_id and project_id = p_project_id;
  return true;
end;
$$;

--
-- Name: save_assurance_observation_decision(uuid, text, uuid, text, text, text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_assurance_observation_decision(p_project_id uuid, p_target_type text, p_observation_id uuid, p_observation_fingerprint text, p_decision text, p_reason text, p_corrected jsonb DEFAULT NULL::jsonb) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare decision_id uuid;
begin
  if public.current_app_user_id() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Your project role cannot review assurance evidence.';
  end if;
  perform 1 from public.projects where id = p_project_id for update;
  if not found then raise exception 'Project was not found.'; end if;
  return public.save_assurance_observation_decision_without_project_lock(
    p_project_id, p_target_type, p_observation_id, p_observation_fingerprint,
    p_decision, p_reason, p_corrected);
end;
$$;

--
-- Name: save_assurance_observation_decision_without_project_lock(uuid, text, uuid, text, text, text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_assurance_observation_decision_without_project_lock(p_project_id uuid, p_target_type text, p_observation_id uuid, p_observation_fingerprint text, p_decision text, p_reason text, p_corrected jsonb DEFAULT NULL::jsonb) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  observation public.assurance_observations%rowtype;
  cost_row public.cost_observations%rowtype;
  previous public.assurance_observation_decisions%rowtype;
  corrected jsonb;
  decision_id uuid;
  v_document_id uuid;
  v_source_hash text;
  v_parser_version text;
  v_contract_version text;
  v_stored_fingerprint text;
  v_cost_measure text;
  v_cost_scope_level text;
begin
  if public.current_app_user_id() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Your project role cannot review assurance evidence.';
  end if;
  if p_observation_id is null
    or p_target_type is null or p_target_type not in ('assurance', 'cost')
    or p_observation_fingerprint is null or p_observation_fingerprint !~ '^[0-9a-f]{64}$'
    or p_decision is null or p_decision not in ('accepted', 'corrected', 'rejected')
    or p_reason is null or length(btrim(p_reason)) not between 1 and 1000 then
    raise exception 'A supported observation, its displayed fingerprint, a decision, and a reason are required.';
  end if;
  if p_decision = 'corrected' and (p_corrected is null or jsonb_typeof(p_corrected) <> 'object') then
    raise exception 'A corrected decision requires a corrected value object.';
  end if;
  if p_decision <> 'corrected' and p_corrected is not null then
    raise exception 'Only a corrected decision carries a corrected value.';
  end if;

  if p_decision = 'corrected' and p_target_type = 'assurance' then
    if p_corrected ? 'percent' and (jsonb_typeof(p_corrected->'percent') <> 'number'
        or (p_corrected->>'percent')::numeric < 0 or (p_corrected->>'percent')::numeric > 100) then
      raise exception 'A corrected progress percentage between 0 and 100 is required.';
    end if;
    if p_corrected ? 'date' and (jsonb_typeof(p_corrected->'date') <> 'string'
        or (p_corrected->>'date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        or (p_corrected->>'date')::date is null) then
      raise exception 'A corrected milestone date must be a valid YYYY-MM-DD date.';
    end if;
    if exists (
      select 1 from jsonb_object_keys(p_corrected) as correction_key(key)
      where correction_key.key not in ('percent', 'date', 'status', 'rating_label', 'rating_value')
    ) then
      raise exception 'Correction supports only progress percent, milestone date, risk status, and risk rating fields.';
    end if;
    if p_corrected ? 'rating_value' and jsonb_typeof(p_corrected->'rating_value') <> 'number' then
      raise exception 'A corrected risk rating value must be a number.';
    end if;
    if p_corrected ? 'status' and coalesce(nullif(p_corrected->>'status', ''), '') = '' then
      raise exception 'A corrected risk status cannot be empty.';
    end if;
  end if;
  if p_decision = 'corrected' and p_target_type = 'cost' then
    if exists (
      select 1 from jsonb_object_keys(p_corrected) as correction_key(key)
      where correction_key.key not in ('normalized_amount', 'currency', 'scope_label')
    ) then
      raise exception 'A cost correction supports only amount, currency, and WBS scope label.';
    end if;
    if p_corrected ? 'normalized_amount' and (jsonb_typeof(p_corrected->'normalized_amount') <> 'number') then
      raise exception 'A corrected cost amount must be a number.';
    end if;
    if p_corrected ? 'currency' and coalesce(p_corrected->>'currency', '') !~ '^[A-Z]{3}$' then
      raise exception 'A corrected currency must be a three-letter code.';
    end if;
    if p_corrected ? 'scope_label' and coalesce(nullif(p_corrected->>'scope_label', ''), '') = '' then
      raise exception 'A corrected WBS scope label cannot be empty.';
    end if;
  end if;

  if p_target_type = 'assurance' then
    select o.* into observation
    from public.assurance_observations o
    join public.documents d on d.id = o.document_id and d.project_id = p_project_id
    where o.id = p_observation_id and o.project_id = p_project_id
      and d.processing_status in ('completed', 'needs_review')
      and o.source_content_hash = d.content_hash
      and o.parser_version = d.assurance_observation_parser_version
      and o.contract_version = d.assurance_observation_contract_version
    for share of o;
    if not found then
      raise exception 'Observation is not current evidence in this project.';
    end if;
    v_document_id := observation.document_id;
    v_source_hash := observation.source_content_hash;
    v_parser_version := observation.parser_version;
    v_contract_version := observation.contract_version;
    v_stored_fingerprint := observation.observation_fingerprint;
    if p_decision = 'corrected' then
      if observation.observation_type = 'progress' then
        if not p_corrected ? 'percent' then
          raise exception 'A progress correction requires a percent value.';
        end if;
      elsif observation.observation_type = 'milestone' then
        if not p_corrected ? 'date' then
          raise exception 'A milestone correction requires a date value.';
        end if;
      elsif observation.observation_type = 'risk_snapshot' then
        if not (p_corrected ? 'status' or p_corrected ? 'rating_label' or p_corrected ? 'rating_value') then
          raise exception 'A risk correction requires a status or rating field.';
        end if;
      else
        raise exception 'Risk register statements are verbatim source claims; they can be accepted or rejected, not corrected.';
      end if;
    end if;
  else
    select c.* into cost_row
    from public.cost_observations c
    join public.documents d on d.id = c.document_id and d.project_id = p_project_id
    where c.id = p_observation_id and c.project_id = p_project_id
      and d.processing_status in ('completed', 'needs_review')
      and c.source_content_hash = d.content_hash
      and c.parser_version = d.assurance_observation_parser_version
      and c.contract_version = d.assurance_observation_contract_version
    for share of c;
    if not found then
      raise exception 'Observation is not current evidence in this project.';
    end if;
    v_document_id := cost_row.document_id;
    v_source_hash := cost_row.source_content_hash;
    v_parser_version := cost_row.parser_version;
    v_contract_version := cost_row.contract_version;
    v_stored_fingerprint := cost_row.observation_fingerprint;
    v_cost_measure := cost_row.measure;
    v_cost_scope_level := cost_row.scope_level;
    if p_decision = 'corrected' and p_corrected ? 'scope_label'
      and coalesce(v_cost_scope_level, 'project') <> 'wbs' then
      raise exception 'Only a WBS-scoped cost observation can have its scope label corrected; project scope stays as extracted.';
    end if;
    if p_decision = 'corrected' and v_cost_measure = 'approved_baseline' then
      raise exception 'Accept an approved baseline through baseline acceptance, which already records your own decision and note; a correction cannot pre-edit its amount.';
    end if;
  end if;
  if v_stored_fingerprint <> p_observation_fingerprint then
    raise exception 'The observation changed since it was displayed. Refresh and review the current version.';
  end if;
  corrected := p_corrected;

  select * into previous from public.assurance_observation_decisions
  where project_id = p_project_id and document_id = v_document_id
    and source_content_hash = v_source_hash
    and parser_version = v_parser_version
    and contract_version = v_contract_version
    and target_type = p_target_type
    and observation_fingerprint = v_stored_fingerprint
  for update;

  insert into public.assurance_observation_decisions (
    project_id, target_type, document_id, source_content_hash, parser_version, contract_version,
    observation_fingerprint, decision, corrected_observation, reason, decided_by
  ) values (
    p_project_id, p_target_type, v_document_id, v_source_hash,
    v_parser_version, v_contract_version,
    v_stored_fingerprint, p_decision, corrected, btrim(p_reason), public.current_app_user_id()
  )
  on conflict (document_id, source_content_hash, parser_version, contract_version, target_type, observation_fingerprint)
  do update set decision = excluded.decision,
    corrected_observation = excluded.corrected_observation,
    reason = excluded.reason,
    decided_by = excluded.decided_by,
    decided_at = clock_timestamp()
  returning id into decision_id;

  insert into public.audit_events(project_id, actor_id, event_type, entity_type, entity_id, before_state, after_state)
  values (
    p_project_id, public.current_app_user_id(), 'assurance_observation_reviewed',
    case when p_target_type = 'assurance' then 'assurance_observation' else 'cost_observation' end,
    p_observation_id,
    coalesce(to_jsonb(previous), jsonb_build_object('decision_state', 'unreviewed')),
    jsonb_build_object(
      'target_type', p_target_type,
      'decision', p_decision,
      'corrected_observation', corrected,
      'observation_fingerprint', v_stored_fingerprint,
      'source_content_hash', v_source_hash,
      'parser_version', v_parser_version,
      'contract_version', v_contract_version,
      'reason', btrim(p_reason), 'decided_by', public.current_app_user_id())
  );

  -- A new decision changes the source fingerprint, so every finished analysis
  -- of this project is stale: reset it to evidence_ready (mirroring
  -- invalidate_assurance_reference_results) and invalidate any in-flight
  -- attempt so it cannot publish over the new decision.
  perform public.invalidate_assurance_observation_results(p_project_id);
  return decision_id;
end;
$_$;

--
-- Name: save_assurance_progress_decision(uuid, uuid, text, text, text, text, uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_assurance_progress_decision(p_project_id uuid, p_review_id uuid, p_group_key text, p_period_key text, p_candidate_fingerprint text, p_selected_source_key text, p_selected_observation_id uuid, p_role text, p_reason text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare r public.assurance_reviews; decision_id uuid; selected_observation public.assurance_observations%rowtype;
begin
  if public.current_app_user_id() is null or not public.can_upload_project_evidence(p_project_id) then
    raise exception 'Your project role cannot resolve progress conflicts.';
  end if;
  perform 1 from public.projects where id = p_project_id for share;
  if not found then raise exception 'Project was not found.'; end if;
  select * into r from public.assurance_reviews
    where id = p_review_id and project_id = p_project_id for update;
  if not found then raise exception 'Assurance review was not found in this project.'; end if;
  if p_group_key is null or p_group_key !~ '^[0-9a-f]{64}$'
    or p_period_key is null or p_period_key !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
    or p_candidate_fingerprint is null or p_candidate_fingerprint !~ '^[0-9a-f]{64}$'
    or p_selected_source_key is null or p_selected_source_key !~ '^[0-9a-f]{64}$'
    or p_selected_observation_id is null
    or p_role is null or p_role not in ('baseline', 'current')
    or p_reason is null or length(btrim(p_reason)) not between 1 and 1000 then
    raise exception 'A valid progress source, period, role, and decision reason are required.';
  end if;
  if not public.assurance_analysis_is_current(p_project_id, p_review_id) then
    raise exception 'Run analysis on the current evidence before resolving a progress conflict.';
  end if;

  if not exists (
    select 1
    from jsonb_array_elements(case
      when jsonb_typeof(r.analysis_metadata->'progress_observations') = 'array'
        then r.analysis_metadata->'progress_observations'
      else '[]'::jsonb end) scope(value)
    cross join lateral jsonb_array_elements(case
      when jsonb_typeof(scope.value->'conflicts') = 'array' then scope.value->'conflicts'
      else '[]'::jsonb end) conflict(value)
    cross join lateral jsonb_array_elements(case
      when jsonb_typeof(conflict.value->'candidates') = 'array' then conflict.value->'candidates'
      else '[]'::jsonb end) candidate(value)
    cross join lateral jsonb_array_elements(case
      when jsonb_typeof(candidate.value->'observations') = 'array' then candidate.value->'observations'
      else '[]'::jsonb end) observation(value)
    where conflict.value->>'groupKey' = p_group_key
      and conflict.value->>'periodKey' = p_period_key
      and conflict.value->>'candidateFingerprint' = p_candidate_fingerprint
      and conflict.value->>'role' = p_role
      and candidate.value->>'sourceKey' = p_selected_source_key
      and observation.value->'sourceRef'->>'observationId' = p_selected_observation_id::text
  ) then
    raise exception 'Selected source is not one of the current conflict alternatives.';
  end if;

  select o.* into selected_observation
  from public.assurance_observations o
  join public.documents d on d.id = o.document_id and d.project_id = p_project_id
  join public.assurance_review_documents l
    on l.document_id = d.id and l.project_id = p_project_id and l.review_id = p_review_id
  where o.id = p_selected_observation_id and o.project_id = p_project_id
    and o.domain = 'progress' and o.observation_type = 'progress'
    and l.evidence_role = p_role
    and d.processing_status in ('completed', 'needs_review')
    and o.source_content_hash = d.content_hash
    and o.parser_version = d.assurance_observation_parser_version
    and o.contract_version = d.assurance_observation_contract_version
  for share of o;
  if not found then
    raise exception 'Selected progress observation is no longer current evidence for this review.';
  end if;

  insert into public.assurance_progress_decisions (
    project_id, review_id, group_key, period_key, role, candidate_fingerprint,
    selected_source_key, selected_observation_id, selected_document_id,
    source_content_hash, parser_version, contract_version, evidence_chunk_index,
    reason, decided_by
  ) values (
    p_project_id, p_review_id, p_group_key, p_period_key, p_role,
    p_candidate_fingerprint, p_selected_source_key, p_selected_observation_id,
    selected_observation.document_id, selected_observation.source_content_hash,
    selected_observation.parser_version, selected_observation.contract_version,
    selected_observation.evidence_chunk_index, btrim(p_reason), public.current_app_user_id()
  ) returning id into decision_id;

  update public.assurance_reviews set status = 'evidence_ready', current_step = 'analysis',
    analysis_error = null, approved_at = null, reviewed_by = null,
    analysis_metadata = analysis_metadata || case
      when analysis_metadata->'latest_attempt'->>'outcome' = 'analyzing' then
        jsonb_build_object('latest_attempt', analysis_metadata->'latest_attempt' ||
          jsonb_build_object('outcome', 'invalidated', 'finished_at', clock_timestamp()))
      else '{}'::jsonb end,
    updated_at = clock_timestamp()
  where id = p_review_id and project_id = p_project_id;
  return decision_id;
end;
$_$;

--
-- Name: save_document_chunks(uuid, uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_document_chunks(p_job_id uuid, p_claim_token uuid, p_chunks jsonb) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  job public.ai_jobs%rowtype;
  chunk jsonb;
  chunk_ordinal integer;
  saved integer := 0;
begin
  perform public.assert_document_job_owner(p_job_id, p_claim_token);

  select * into job from public.ai_jobs where id = p_job_id;

  if p_chunks is null or jsonb_typeof(p_chunks) <> 'array' then
    raise exception 'Chunk checkpoint rejected: chunks array is required.';
  end if;

  for chunk, chunk_ordinal in
    select value, ord - 1
    from jsonb_array_elements(p_chunks) with ordinality as items(value, ord)
  loop
    continue when coalesce(chunk->>'chunk_text', '') = '';

    insert into public.document_chunks (
      project_id,
      document_id,
      chunk_index,
      chunk_text,
      page_number,
      section_label,
      parser_metadata
    ) values (
      job.project_id,
      job.document_id,
      coalesce((chunk->>'chunk_index')::integer, chunk_ordinal),
      chunk->>'chunk_text',
      nullif(chunk->>'page_number', '')::integer,
      chunk->>'section_label',
      coalesce(chunk->'parser_metadata', jsonb_build_object('source', 'document_worker'))
    )
    on conflict (document_id, chunk_index) do update
      set
        chunk_text = excluded.chunk_text,
        page_number = excluded.page_number,
        section_label = excluded.section_label,
        parser_metadata = excluded.parser_metadata;
    saved := saved + 1;
  end loop;

  return saved;
end;
$$;

--
-- Name: save_extraction_group(uuid, uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_extraction_group(p_job_id uuid, p_claim_token uuid, p_group jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  job public.ai_jobs%rowtype;
  group_status text;
begin
  perform public.assert_document_job_owner(p_job_id, p_claim_token);

  select * into job from public.ai_jobs where id = p_job_id;

  group_status := p_group->>'status';
  if group_status not in ('completed', 'failed') then
    raise exception 'Extraction group checkpoint rejected: status must be completed or failed.';
  end if;

  insert into public.document_extraction_groups (
    project_id,
    document_id,
    group_key,
    content_hash,
    parser_version,
    schema_version,
    group_index,
    chunk_start_index,
    chunk_end_index,
    status,
    result,
    attempt_count,
    provider,
    model,
    last_error
  ) values (
    job.project_id,
    job.document_id,
    p_group->>'group_key',
    p_group->>'content_hash',
    p_group->>'parser_version',
    p_group->>'schema_version',
    coalesce((p_group->>'group_index')::integer, 0),
    (p_group->>'chunk_start_index')::integer,
    (p_group->>'chunk_end_index')::integer,
    group_status,
    case when jsonb_typeof(p_group->'result') = 'null' then null else p_group->'result' end,
    greatest(coalesce((p_group->>'attempt_count')::integer, 1), 0),
    p_group->>'provider',
    p_group->>'model',
    case
      when jsonb_typeof(p_group->'last_error') = 'null' then null
      else left(p_group->>'last_error', 1000)
    end
  )
  on conflict (document_id, group_key) do update
    set
      content_hash = excluded.content_hash,
      parser_version = excluded.parser_version,
      schema_version = excluded.schema_version,
      group_index = excluded.group_index,
      chunk_start_index = excluded.chunk_start_index,
      chunk_end_index = excluded.chunk_end_index,
      status = excluded.status,
      result = excluded.result,
      attempt_count = excluded.attempt_count,
      provider = excluded.provider,
      model = excluded.model,
      last_error = excluded.last_error,
      updated_at = now();

  -- Checkpoint and heartbeat commit atomically: a group write either lands
  -- together with a renewed lease, or the stale attempt is rejected whole.
  update public.ai_jobs
  set
    lease_expires_at = now() + interval '30 minutes',
    updated_at = now()
  where id = p_job_id;
end;
$$;

--
-- Name: search_project_document_chunks(uuid, text, text, date, uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.search_project_document_chunks(p_project_id uuid, p_query text, p_evidence_role text DEFAULT NULL::text, p_reporting_period date DEFAULT NULL::date, p_review_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 8) RETURNS TABLE(chunk_id uuid, project_id uuid, document_id uuid, chunk_index integer, chunk_text text, page_number integer, section_label text, parser_metadata jsonb, document_title text, document_file_name text, confirmed_evidence_role text, confirmed_reporting_period date, review_ids uuid[], rank real)
    LANGUAGE sql STABLE
    SET search_path TO 'pg_catalog', 'public'
    AS $$
  with query_terms as (
    select distinct
      pg_catalog.websearch_to_tsquery('simple'::pg_catalog.regconfig, term) as term_query
    from pg_catalog.regexp_split_to_table(coalesce(p_query, ''), '\s+') as term
    where term <> '' and pg_catalog.lower(term) not in ('or', 'and', 'not')
  ),
  search_query as (
    select
      pg_catalog.websearch_to_tsquery('simple'::pg_catalog.regconfig, coalesce(p_query, '')) as exact_query,
      pg_catalog.websearch_to_tsquery(
        'simple'::pg_catalog.regconfig,
        coalesce((
          select string_agg(term, ' OR ')
          from pg_catalog.regexp_split_to_table(coalesce(p_query, ''), '\s+') as term
          where term <> '' and pg_catalog.lower(term) not in ('or', 'and', 'not')
        ), '')
      ) as relaxed_query
  )
  select
    c.id as chunk_id,
    c.project_id,
    c.document_id,
    c.chunk_index,
    c.chunk_text,
    c.page_number,
    c.section_label,
    c.parser_metadata,
    d.title as document_title,
    d.file_name as document_file_name,
    d.confirmed_evidence_role,
    d.confirmed_reporting_period,
    linked_reviews.review_ids,
    case
      when c.search_vector @@ search_query.exact_query
        then 1.0::real + pg_catalog.ts_rank_cd(c.search_vector, search_query.exact_query)::real
      else pg_catalog.ts_rank_cd(c.search_vector, search_query.relaxed_query)::real
    end as rank
  from public.document_chunks as c
  join public.documents as d
    on d.id = c.document_id
    and d.project_id = c.project_id
  cross join search_query
  left join lateral (
    select pg_catalog.array_agg(ard.review_id order by r.reporting_period desc) as review_ids
    from public.assurance_review_documents as ard
    join public.assurance_reviews as r
      on r.id = ard.review_id
      and r.project_id = p_project_id
    where ard.project_id = p_project_id
      and ard.document_id = d.id
      and (p_review_id is null or ard.review_id = p_review_id)
  ) as linked_reviews on true
  where public.current_app_user_id() is not null
    and public.is_project_member(p_project_id)
    and c.project_id = p_project_id
    and d.project_id = p_project_id
    and d.processing_status = 'completed'
    and pg_catalog.numnode(search_query.relaxed_query) > 0
    and c.search_vector @@ search_query.relaxed_query
    and (
      c.search_vector @@ search_query.exact_query
      or (
        select count(*)
        from query_terms as matched_term
        where c.search_vector @@ matched_term.term_query
      ) >= 2
    )
    and (
      p_review_id is null
      or (
        exists (
          select 1
          from public.assurance_reviews as scoped_review
          where scoped_review.id = p_review_id
            and scoped_review.project_id = p_project_id
        )
        and exists (
          select 1
          from public.assurance_review_documents as scoped_document
          where scoped_document.project_id = p_project_id
            and scoped_document.review_id = p_review_id
            and scoped_document.document_id = d.id
        )
      )
    )
    and (
      p_reporting_period is null
      or d.confirmed_reporting_period = p_reporting_period
      or exists (
        select 1
        from public.assurance_review_documents as period_document
        join public.assurance_reviews as period_review
          on period_review.id = period_document.review_id
          and period_review.project_id = p_project_id
        where period_document.project_id = p_project_id
          and period_document.document_id = d.id
          and period_review.reporting_period = p_reporting_period
          and (p_review_id is null or period_review.id = p_review_id)
      )
    )
    and (
      p_evidence_role is null
      or d.confirmed_evidence_role = p_evidence_role
      or exists (
        select 1
        from public.assurance_review_documents as role_document
        where role_document.project_id = p_project_id
          and role_document.document_id = d.id
          and role_document.evidence_role = p_evidence_role
          and (p_review_id is null or role_document.review_id = p_review_id)
      )
    )
  order by rank desc, d.created_at desc, c.chunk_index
  limit case
    when coalesce(p_limit, 8) < 1 then 1
    when coalesce(p_limit, 8) > 12 then 12
    else coalesce(p_limit, 8)
  end;
$$;

--
-- Name: signal_assessment_after_cost_baseline(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.signal_assessment_after_cost_baseline() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  project uuid;
  effective date;
begin
  if tg_op = 'DELETE' then
    project := old.project_id;
    effective := old.effective_date;
  else
    project := new.project_id;
    effective := new.effective_date;
  end if;
  -- An approved baseline changes every cut-off it is effective for or later.
  perform public.signal_assurance_assessment_from(project, effective, 'cost_baseline_change');
  return null;
end;
$$;

--
-- Name: signal_assessment_after_document_confirmation(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.signal_assessment_after_document_confirmation() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  -- A null role is not assessable; `in (...)` on null would make the flag null.
  was_assessable boolean := coalesce(old.confirmed_evidence_role in ('baseline', 'current'), false);
  is_assessable boolean := coalesce(new.confirmed_evidence_role in ('baseline', 'current'), false);
begin
  -- Confirming, editing, or clearing supporting evidence never changes which
  -- documents a cut-off may use, so it never queues an assessment.
  if not was_assessable and not is_assessable then
    return null;
  end if;

  -- A real move: assessable before and after, both periods named. Re-derive
  -- from the earlier of the two so the cut-off it left is retired too.
  if was_assessable and is_assessable
    and old.confirmed_reporting_period is not null
    and new.confirmed_reporting_period is not null then
    perform public.signal_assurance_assessment_from(
      new.project_id,
      least(old.confirmed_reporting_period, new.confirmed_reporting_period),
      'document_confirmation');
    return null;
  end if;

  -- Entering/leaving assessability or gaining/losing a period changes the
  -- global gap list on snapshots earlier than the old/new period too, so every
  -- known cut-off is re-derived.
  perform public.signal_assurance_assessment_all(new.project_id, 'document_confirmation');
  return null;
end;
$$;

--
-- Name: signal_assessment_after_mapping(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.signal_assessment_after_mapping() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  project uuid;
begin
  if tg_op = 'DELETE' then
    project := old.project_id;
  else
    project := new.project_id;
  end if;
  -- An accepted mapping applies wherever its label appears, so every known
  -- cut-off is re-derived.
  perform public.signal_assurance_assessment_all(project, 'mapping_change');
  return null;
end;
$$;

--
-- Name: signal_assessment_after_observation_decision(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.signal_assessment_after_observation_decision() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  project uuid;
  document uuid;
  cutoff date;
begin
  if tg_op = 'DELETE' then
    project := old.project_id;
    document := old.document_id;
  else
    project := new.project_id;
    document := new.document_id;
  end if;
  select d.confirmed_reporting_period into cutoff
  from public.documents d where d.id = document and d.project_id = project;
  perform public.signal_assurance_assessment_from(project, cutoff, 'observation_decision');
  return null;
end;
$$;

--
-- Name: signal_assessment_after_progress_rag_rule(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.signal_assessment_after_progress_rag_rule() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  project uuid;
begin
  if tg_op = 'DELETE' then
    project := old.project_id;
  else
    project := new.project_id;
  end if;
  perform public.signal_assurance_assessment_all(project, 'progress_rag_rule_change');
  return null;
end;
$$;

--
-- Name: signal_assurance_assessment_all(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.signal_assurance_assessment_all(p_project_id uuid, p_reason text) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  earliest date;
begin
  select min(known.cutoff) into earliest
  from (
    select j.cutoff from public.assurance_assessment_jobs j where j.project_id = p_project_id
    union
    select s.cutoff from public.assurance_assessment_snapshots s where s.project_id = p_project_id
    union
    select d.confirmed_reporting_period from public.documents d
      where d.project_id = p_project_id
        and d.confirmed_reporting_period is not null
        and d.confirmed_evidence_role in ('baseline', 'current')
  ) known;
  if earliest is null then
    return 0;
  end if;
  return public.signal_assurance_assessment_from(p_project_id, earliest, p_reason);
end;
$$;

--
-- Name: signal_assurance_assessment_for_document(uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.signal_assurance_assessment_for_document(p_project_id uuid, p_document_id uuid, p_reason text DEFAULT 'document_publication'::text) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  cutoff date;
begin
  if p_project_id is null or p_document_id is null then
    return 0;
  end if;
  select d.confirmed_reporting_period into cutoff
  from public.documents d
  where d.id = p_document_id
    and d.project_id = p_project_id
    and d.confirmed_evidence_role in ('baseline', 'current');
  if cutoff is null then
    return 0;
  end if;
  return public.signal_assurance_assessment_from(p_project_id, cutoff, p_reason);
end;
$$;

--
-- Name: signal_assurance_assessment_from(uuid, date, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.signal_assurance_assessment_from(p_project_id uuid, p_cutoff date, p_reason text) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  affected date;
  queued integer := 0;
begin
  if p_project_id is null or p_cutoff is null then
    return 0;
  end if;
  for affected in
    select distinct known.cutoff
    from (
      select j.cutoff from public.assurance_assessment_jobs j where j.project_id = p_project_id
      union
      select s.cutoff from public.assurance_assessment_snapshots s where s.project_id = p_project_id
      union
      -- Only an assessable role contributes a cut-off. A supporting document's
      -- period is reference metadata, never an assessment period.
      select d.confirmed_reporting_period from public.documents d
        where d.project_id = p_project_id
          and d.confirmed_reporting_period is not null
          and d.confirmed_evidence_role in ('baseline', 'current')
    ) known
    where known.cutoff >= p_cutoff
    order by known.cutoff
  loop
    perform public.enqueue_assurance_assessment(p_project_id, affected, p_reason);
    queued := queued + 1;
  end loop;
  return queued;
end;
$$;

--
-- Name: COLUMN assistant_interactions.conversation_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.assistant_interactions.conversation_id IS 'Explicit per-project, per-user Advisor conversation scope; legacy interactions remain unscoped.';

--
-- Name: TABLE document_upload_submissions; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.document_upload_submissions IS 'Durable lineage for one-file or multi-file evidence intake submissions.';

--
-- Name: COLUMN document_upload_submissions.archive_manifest; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.document_upload_submissions.archive_manifest IS 'Safe, per-member ZIP import outcomes; never contains archive member bytes.';

--
-- Name: COLUMN document_upload_submissions.batch_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.document_upload_submissions.batch_id IS 'Shared durable identifier grouping ordinary-file submissions with per-archive ZIP submissions from one selection.';

--
-- Name: COLUMN documents.document_type; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.documents.document_type IS 'Legacy-compatible document type value; unknown for new unclassified uploads.';

--
-- Name: COLUMN documents.document_date; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.documents.document_date IS 'Optional artifact date; upload time is recorded separately in created_at.';

--
-- Name: COLUMN documents.evidence_role; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.documents.evidence_role IS 'AI-organized role for the latest automatic project assessment.';

--
-- Name: COLUMN documents.classification_reason; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.documents.classification_reason IS 'Short evidence-grounded explanation of the AI document classification.';

--
-- Name: COLUMN documents.detected_reporting_period; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.documents.detected_reporting_period IS 'AI-suggested reporting period; null when unknown.';

--
-- Name: COLUMN documents.document_type_hint; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.documents.document_type_hint IS 'Optional type selected at intake; never treated as an AI suggestion or reviewer confirmation.';

--
-- Name: COLUMN documents.document_date_hint; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.documents.document_date_hint IS 'Optional intake date hint; distinct from AI suggestion and reviewer confirmation.';

--
-- Name: COLUMN documents.reporting_period_hint; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.documents.reporting_period_hint IS 'Optional intake reporting period; null when unknown.';

--
-- Name: COLUMN documents.workstream_hint; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.documents.workstream_hint IS 'Optional intake workstream hint.';

--
-- Name: COLUMN documents.suggested_document_type; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.documents.suggested_document_type IS 'AI-suggested artifact type; separate from reviewer-confirmed metadata.';

--
-- Name: COLUMN documents.confirmed_document_type; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.documents.confirmed_document_type IS 'Reviewer-confirmed artifact type, taking precedence over suggestions.';

--
-- Name: COLUMN documents.suggested_document_date; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.documents.suggested_document_date IS 'AI-suggested artifact date; null when unknown.';

--
-- Name: COLUMN documents.suggested_workstream; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.documents.suggested_workstream IS 'AI-suggested workstream; null when unknown.';

--
-- Name: COLUMN documents.suggested_evidence_role; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.documents.suggested_evidence_role IS 'AI-suggested review role; null until context supports a suggestion.';

--
-- Name: COLUMN documents.confirmed_evidence_role; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.documents.confirmed_evidence_role IS 'Reviewer-confirmed review role, taking precedence over suggestions.';

--
-- Name: COLUMN documents.workstream; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.documents.workstream IS 'Optional project workstream label.';

--
-- Name: COLUMN documents.confirmed_reporting_period; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.documents.confirmed_reporting_period IS 'Reviewer-confirmed reporting period, taking precedence over suggestions.';

--
-- Name: COLUMN documents.confirmed_workstream; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.documents.confirmed_workstream IS 'Reviewer-confirmed workstream, taking precedence over suggestions.';

--
-- Name: COLUMN documents.confirmed_by; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.documents.confirmed_by IS 'Reviewer who last confirmed document metadata.';

--
-- Name: COLUMN documents.upload_attempt_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.documents.upload_attempt_id IS 'Server-minted identity of the current upload attempt for this document row; a retry carries it and a new file never inherits it.';

--
-- Name: TABLE progress_rag_rules; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.progress_rag_rules IS 'Reviewer-approved versioned progress RAG thresholds per project. No global default exists; without an active rule the computed progress status is unassessed while reported values and their cited source RAG claims stay visible.';

--
-- Name: ai_jobs ai_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_jobs
    ADD CONSTRAINT ai_jobs_pkey PRIMARY KEY (id);

--
-- Name: anomalies anomalies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.anomalies
    ADD CONSTRAINT anomalies_pkey PRIMARY KEY (id);

--
-- Name: assistant_interactions assistant_interactions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assistant_interactions
    ADD CONSTRAINT assistant_interactions_pkey PRIMARY KEY (id);

--
-- Name: assurance_actions assurance_actions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_actions
    ADD CONSTRAINT assurance_actions_pkey PRIMARY KEY (id);

--
-- Name: assurance_assessment_jobs assurance_assessment_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_assessment_jobs
    ADD CONSTRAINT assurance_assessment_jobs_pkey PRIMARY KEY (id);

--
-- Name: assurance_assessment_jobs assurance_assessment_jobs_project_id_cutoff_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_assessment_jobs
    ADD CONSTRAINT assurance_assessment_jobs_project_id_cutoff_key UNIQUE (project_id, cutoff);

--
-- Name: assurance_assessment_snapshots assurance_assessment_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_assessment_snapshots
    ADD CONSTRAINT assurance_assessment_snapshots_pkey PRIMARY KEY (id);

--
-- Name: assurance_assessment_snapshots assurance_assessment_snapshots_project_id_cutoff_generation_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_assessment_snapshots
    ADD CONSTRAINT assurance_assessment_snapshots_project_id_cutoff_generation_key UNIQUE (project_id, cutoff, generation);

--
-- Name: assurance_findings assurance_findings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_findings
    ADD CONSTRAINT assurance_findings_pkey PRIMARY KEY (id);

--
-- Name: assurance_findings assurance_findings_review_id_domain_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_findings
    ADD CONSTRAINT assurance_findings_review_id_domain_key UNIQUE (review_id, domain);

--
-- Name: assurance_observation_coverage assurance_observation_coverag_document_id_source_content_ha_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_observation_coverage
    ADD CONSTRAINT assurance_observation_coverag_document_id_source_content_ha_key UNIQUE (document_id, source_content_hash, parser_version, contract_version, domain);

--
-- Name: assurance_observation_coverage assurance_observation_coverage_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_observation_coverage
    ADD CONSTRAINT assurance_observation_coverage_pkey PRIMARY KEY (id);

--
-- Name: assurance_observation_decisions assurance_observation_decisio_document_id_source_content_ha_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_observation_decisions
    ADD CONSTRAINT assurance_observation_decisio_document_id_source_content_ha_key UNIQUE (document_id, source_content_hash, parser_version, contract_version, target_type, observation_fingerprint);

--
-- Name: assurance_observation_decisions assurance_observation_decisions_observation_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_observation_decisions
    ADD CONSTRAINT assurance_observation_decisions_observation_unique UNIQUE (document_id, source_content_hash, parser_version, contract_version, target_type, observation_fingerprint);

--
-- Name: assurance_observation_decisions assurance_observation_decisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_observation_decisions
    ADD CONSTRAINT assurance_observation_decisions_pkey PRIMARY KEY (id);

--
-- Name: assurance_observations assurance_observations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_observations
    ADD CONSTRAINT assurance_observations_pkey PRIMARY KEY (id);

--
-- Name: assurance_progress_decisions assurance_progress_decisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_progress_decisions
    ADD CONSTRAINT assurance_progress_decisions_pkey PRIMARY KEY (id);

--
-- Name: assurance_review_documents assurance_review_documents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_review_documents
    ADD CONSTRAINT assurance_review_documents_pkey PRIMARY KEY (id);

--
-- Name: assurance_review_documents assurance_review_documents_review_id_document_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_review_documents
    ADD CONSTRAINT assurance_review_documents_review_id_document_id_key UNIQUE (review_id, document_id);

--
-- Name: assurance_reviews assurance_reviews_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_reviews
    ADD CONSTRAINT assurance_reviews_pkey PRIMARY KEY (id);

--
-- Name: assurance_reviews assurance_reviews_project_id_reporting_period_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_reviews
    ADD CONSTRAINT assurance_reviews_project_id_reporting_period_key UNIQUE (project_id, reporting_period);

--
-- Name: audit_events audit_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_pkey PRIMARY KEY (id);

--
-- Name: cost_baselines cost_baselines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cost_baselines
    ADD CONSTRAINT cost_baselines_pkey PRIMARY KEY (id);

--
-- Name: cost_observations cost_observations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cost_observations
    ADD CONSTRAINT cost_observations_pkey PRIMARY KEY (id);

--
-- Name: dashboard_critical_alerts dashboard_critical_alerts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dashboard_critical_alerts
    ADD CONSTRAINT dashboard_critical_alerts_pkey PRIMARY KEY (id);

--
-- Name: dashboard_health_snapshots dashboard_health_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dashboard_health_snapshots
    ADD CONSTRAINT dashboard_health_snapshots_pkey PRIMARY KEY (id);

--
-- Name: dashboard_health_snapshots dashboard_health_snapshots_project_id_dimension_snapshot_da_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dashboard_health_snapshots
    ADD CONSTRAINT dashboard_health_snapshots_project_id_dimension_snapshot_da_key UNIQUE (project_id, dimension, snapshot_date);

--
-- Name: document_chunks document_chunks_document_id_chunk_index_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_chunks
    ADD CONSTRAINT document_chunks_document_id_chunk_index_key UNIQUE (document_id, chunk_index);

--
-- Name: document_chunks document_chunks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_chunks
    ADD CONSTRAINT document_chunks_pkey PRIMARY KEY (id);

--
-- Name: document_extraction_groups document_extraction_groups_document_id_group_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_extraction_groups
    ADD CONSTRAINT document_extraction_groups_document_id_group_key_key UNIQUE (document_id, group_key);

--
-- Name: document_extraction_groups document_extraction_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_extraction_groups
    ADD CONSTRAINT document_extraction_groups_pkey PRIMARY KEY (id);

--
-- Name: document_summaries document_summaries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_summaries
    ADD CONSTRAINT document_summaries_pkey PRIMARY KEY (id);

--
-- Name: document_summary_sources document_summary_sources_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_summary_sources
    ADD CONSTRAINT document_summary_sources_pkey PRIMARY KEY (id);

--
-- Name: document_upload_submissions document_upload_submissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_upload_submissions
    ADD CONSTRAINT document_upload_submissions_pkey PRIMARY KEY (id);

--
-- Name: documents documents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_pkey PRIMARY KEY (id);

--
-- Name: documents documents_storage_path_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_storage_path_key UNIQUE (storage_path);

--
-- Name: evidence_links evidence_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.evidence_links
    ADD CONSTRAINT evidence_links_pkey PRIMARY KEY (id);

--
-- Name: extracted_facts extracted_facts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.extracted_facts
    ADD CONSTRAINT extracted_facts_pkey PRIMARY KEY (id);

--
-- Name: extraction_runs extraction_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.extraction_runs
    ADD CONSTRAINT extraction_runs_pkey PRIMARY KEY (id);

--
-- Name: milestone_mappings milestone_mappings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.milestone_mappings
    ADD CONSTRAINT milestone_mappings_pkey PRIMARY KEY (id);

--
-- Name: organizations organizations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT organizations_pkey PRIMARY KEY (id);

--
-- Name: profiles profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);

--
-- Name: progress_rag_rules progress_rag_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.progress_rag_rules
    ADD CONSTRAINT progress_rag_rules_pkey PRIMARY KEY (id);

--
-- Name: progress_rag_rules progress_rag_rules_project_id_rule_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.progress_rag_rules
    ADD CONSTRAINT progress_rag_rules_project_id_rule_version_key UNIQUE (project_id, rule_version);

--
-- Name: project_members project_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_members
    ADD CONSTRAINT project_members_pkey PRIMARY KEY (id);

--
-- Name: project_members project_members_project_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_members
    ADD CONSTRAINT project_members_project_id_user_id_key UNIQUE (project_id, user_id);

--
-- Name: projects projects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_pkey PRIMARY KEY (id);

--
-- Name: recommended_actions recommended_actions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recommended_actions
    ADD CONSTRAINT recommended_actions_pkey PRIMARY KEY (id);

--
-- Name: report_exports report_exports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.report_exports
    ADD CONSTRAINT report_exports_pkey PRIMARY KEY (id);

--
-- Name: report_previews report_previews_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.report_previews
    ADD CONSTRAINT report_previews_pkey PRIMARY KEY (id);

--
-- Name: risk_identity_mappings risk_identity_mappings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_identity_mappings
    ADD CONSTRAINT risk_identity_mappings_pkey PRIMARY KEY (id);

--
-- Name: risk_scale_mappings risk_scale_mappings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_scale_mappings
    ADD CONSTRAINT risk_scale_mappings_pkey PRIMARY KEY (id);

--
-- Name: wbs_mappings wbs_mappings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wbs_mappings
    ADD CONSTRAINT wbs_mappings_pkey PRIMARY KEY (id);

--
-- Name: ai_jobs_document_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ai_jobs_document_id_idx ON public.ai_jobs USING btree (document_id);

--
-- Name: ai_jobs_project_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ai_jobs_project_id_idx ON public.ai_jobs USING btree (project_id);

--
-- Name: ai_jobs_queue_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ai_jobs_queue_idx ON public.ai_jobs USING btree (job_type, status, created_at) WHERE (status = ANY (ARRAY['queued'::public.document_processing_status, 'processing'::public.document_processing_status]));

--
-- Name: anomalies_ai_job_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX anomalies_ai_job_idx ON public.anomalies USING btree (ai_job_id) WHERE (ai_job_id IS NOT NULL);

--
-- Name: anomalies_project_category_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX anomalies_project_category_idx ON public.anomalies USING btree (project_id, category, severity, status);

--
-- Name: anomalies_project_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX anomalies_project_created_idx ON public.anomalies USING btree (project_id, created_at DESC);

--
-- Name: assistant_interactions_conversation_scope_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX assistant_interactions_conversation_scope_idx ON public.assistant_interactions USING btree (project_id, user_id, conversation_id, created_at DESC) WHERE (conversation_id IS NOT NULL);

--
-- Name: assistant_interactions_project_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX assistant_interactions_project_created_idx ON public.assistant_interactions USING btree (project_id, created_at DESC);

--
-- Name: assurance_actions_project_review_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX assurance_actions_project_review_idx ON public.assurance_actions USING btree (project_id, review_id, status);

--
-- Name: assurance_actions_review_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX assurance_actions_review_status_idx ON public.assurance_actions USING btree (review_id, status, priority);

--
-- Name: assurance_assessment_jobs_claim_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX assurance_assessment_jobs_claim_idx ON public.assurance_assessment_jobs USING btree (status, available_at, created_at) WHERE (status = 'queued'::text);

--
-- Name: assurance_assessment_jobs_project_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX assurance_assessment_jobs_project_idx ON public.assurance_assessment_jobs USING btree (project_id, status);

--
-- Name: assurance_assessment_snapshots_live_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX assurance_assessment_snapshots_live_idx ON public.assurance_assessment_snapshots USING btree (project_id, cutoff DESC) WHERE (superseded_at IS NULL);

--
-- Name: assurance_assessment_snapshots_project_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX assurance_assessment_snapshots_project_idx ON public.assurance_assessment_snapshots USING btree (project_id, cutoff DESC, generation DESC);

--
-- Name: assurance_findings_project_review_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX assurance_findings_project_review_idx ON public.assurance_findings USING btree (project_id, review_id, domain);

--
-- Name: assurance_findings_review_domain_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX assurance_findings_review_domain_idx ON public.assurance_findings USING btree (review_id, domain);

--
-- Name: assurance_observation_coverage_current_source_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX assurance_observation_coverage_current_source_idx ON public.assurance_observation_coverage USING btree (document_id, source_content_hash, parser_version, contract_version, domain);

--
-- Name: assurance_observation_decisions_document_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX assurance_observation_decisions_document_idx ON public.assurance_observation_decisions USING btree (project_id, document_id, decided_at, id);

--
-- Name: assurance_observations_current_source_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX assurance_observations_current_source_idx ON public.assurance_observations USING btree (document_id, source_content_hash, parser_version, contract_version, domain);

--
-- Name: assurance_progress_decisions_review_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX assurance_progress_decisions_review_idx ON public.assurance_progress_decisions USING btree (project_id, review_id, decided_at, id);

--
-- Name: assurance_review_documents_review_role_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX assurance_review_documents_review_role_idx ON public.assurance_review_documents USING btree (review_id, evidence_role);

--
-- Name: assurance_reviews_project_period_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX assurance_reviews_project_period_idx ON public.assurance_reviews USING btree (project_id, reporting_period DESC);

--
-- Name: audit_events_project_entity_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_events_project_entity_idx ON public.audit_events USING btree (project_id, entity_type, entity_id, created_at DESC);

--
-- Name: cost_baselines_active_scope_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX cost_baselines_active_scope_idx ON public.cost_baselines USING btree (project_id, scope_level, COALESCE(scope_label, ''::text)) WHERE (state = 'accepted'::text);

--
-- Name: cost_baselines_project_scope_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cost_baselines_project_scope_idx ON public.cost_baselines USING btree (project_id, scope_level, effective_date DESC);

--
-- Name: cost_observations_document_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cost_observations_document_idx ON public.cost_observations USING btree (document_id);

--
-- Name: cost_observations_project_measure_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cost_observations_project_measure_idx ON public.cost_observations USING btree (project_id, measure, scope_level);

--
-- Name: cost_observations_versioned_scope_identity_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX cost_observations_versioned_scope_identity_idx ON public.cost_observations USING btree (document_id, source_content_hash, parser_version, contract_version, measure, scope_level, evidence_chunk_index, source_value, COALESCE(scope_label, ''::text)) WHERE (source_content_hash IS NOT NULL);

--
-- Name: dashboard_alerts_project_severity_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX dashboard_alerts_project_severity_idx ON public.dashboard_critical_alerts USING btree (project_id, severity, created_at DESC);

--
-- Name: dashboard_critical_alerts_ai_job_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX dashboard_critical_alerts_ai_job_idx ON public.dashboard_critical_alerts USING btree (ai_job_id) WHERE (ai_job_id IS NOT NULL);

--
-- Name: dashboard_health_project_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX dashboard_health_project_date_idx ON public.dashboard_health_snapshots USING btree (project_id, snapshot_date DESC);

--
-- Name: document_chunks_document_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX document_chunks_document_id_idx ON public.document_chunks USING btree (document_id);

--
-- Name: document_chunks_project_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX document_chunks_project_id_idx ON public.document_chunks USING btree (project_id);

--
-- Name: document_chunks_search_vector_gin_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX document_chunks_search_vector_gin_idx ON public.document_chunks USING gin (search_vector);

--
-- Name: document_extraction_groups_project_document_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX document_extraction_groups_project_document_idx ON public.document_extraction_groups USING btree (project_id, document_id);

--
-- Name: document_summaries_project_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX document_summaries_project_id_idx ON public.document_summaries USING btree (project_id);

--
-- Name: document_upload_submissions_project_batch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX document_upload_submissions_project_batch_idx ON public.document_upload_submissions USING btree (project_id, batch_id, created_at);

--
-- Name: document_upload_submissions_project_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX document_upload_submissions_project_created_idx ON public.document_upload_submissions USING btree (project_id, created_at DESC);

--
-- Name: documents_completed_period_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX documents_completed_period_idx ON public.documents USING btree (project_id, detected_reporting_period DESC, document_date DESC) WHERE (processing_status = 'completed'::public.document_processing_status);

--
-- Name: documents_project_content_hash_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX documents_project_content_hash_idx ON public.documents USING btree (project_id, content_hash);

--
-- Name: documents_project_evidence_role_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX documents_project_evidence_role_idx ON public.documents USING btree (project_id, evidence_role, document_date DESC);

--
-- Name: documents_project_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX documents_project_id_idx ON public.documents USING btree (project_id);

--
-- Name: documents_project_upload_attempt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX documents_project_upload_attempt_idx ON public.documents USING btree (project_id, upload_attempt_id) WHERE (upload_attempt_id IS NOT NULL);

--
-- Name: documents_submission_archive_member_identity_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX documents_submission_archive_member_identity_idx ON public.documents USING btree (submission_id, archive_member_identity) WHERE (archive_member_identity IS NOT NULL);

--
-- Name: documents_submission_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX documents_submission_id_idx ON public.documents USING btree (submission_id, created_at);

--
-- Name: evidence_links_project_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX evidence_links_project_id_idx ON public.evidence_links USING btree (project_id);

--
-- Name: extracted_facts_project_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX extracted_facts_project_id_idx ON public.extracted_facts USING btree (project_id);

--
-- Name: extraction_runs_ai_job_unique_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX extraction_runs_ai_job_unique_idx ON public.extraction_runs USING btree (ai_job_id);

--
-- Name: milestone_mappings_active_source_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX milestone_mappings_active_source_idx ON public.milestone_mappings USING btree (project_id, source_label) WHERE (state = 'accepted'::text);

--
-- Name: milestone_mappings_project_state_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX milestone_mappings_project_state_idx ON public.milestone_mappings USING btree (project_id, state);

--
-- Name: progress_rag_rules_one_active_per_project; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX progress_rag_rules_one_active_per_project ON public.progress_rag_rules USING btree (project_id) WHERE (state = 'active'::text);

--
-- Name: progress_rag_rules_project_state_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX progress_rag_rules_project_state_idx ON public.progress_rag_rules USING btree (project_id, state);

--
-- Name: project_members_project_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX project_members_project_id_idx ON public.project_members USING btree (project_id);

--
-- Name: project_members_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX project_members_user_id_idx ON public.project_members USING btree (user_id);

--
-- Name: projects_organization_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX projects_organization_id_idx ON public.projects USING btree (organization_id);

--
-- Name: recommended_actions_ai_job_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX recommended_actions_ai_job_idx ON public.recommended_actions USING btree (ai_job_id) WHERE (ai_job_id IS NOT NULL);

--
-- Name: recommended_actions_project_priority_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX recommended_actions_project_priority_idx ON public.recommended_actions USING btree (project_id, priority, due_date);

--
-- Name: recommended_actions_source_anomaly_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX recommended_actions_source_anomaly_idx ON public.recommended_actions USING btree (source_anomaly_id);

--
-- Name: report_exports_project_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX report_exports_project_created_idx ON public.report_exports USING btree (project_id, created_at DESC);

--
-- Name: report_previews_project_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX report_previews_project_created_idx ON public.report_previews USING btree (project_id, created_at DESC);

--
-- Name: report_previews_project_snapshot_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX report_previews_project_snapshot_idx ON public.report_previews USING btree (project_id, snapshot_id);

--
-- Name: risk_identity_mappings_active_source_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX risk_identity_mappings_active_source_idx ON public.risk_identity_mappings USING btree (project_id, source_label) WHERE (state = 'accepted'::text);

--
-- Name: risk_identity_mappings_project_state_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX risk_identity_mappings_project_state_idx ON public.risk_identity_mappings USING btree (project_id, state);

--
-- Name: risk_scale_mappings_active_source_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX risk_scale_mappings_active_source_idx ON public.risk_scale_mappings USING btree (project_id, source_label) WHERE (state = 'accepted'::text);

--
-- Name: risk_scale_mappings_project_state_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX risk_scale_mappings_project_state_idx ON public.risk_scale_mappings USING btree (project_id, state);

--
-- Name: wbs_mappings_active_source_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX wbs_mappings_active_source_idx ON public.wbs_mappings USING btree (project_id, source_label) WHERE (state = 'accepted'::text);

--
-- Name: wbs_mappings_project_state_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wbs_mappings_project_state_idx ON public.wbs_mappings USING btree (project_id, state);

--
-- Name: assurance_observation_coverage assurance_observation_coverage_prior_risk_reference_change; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER assurance_observation_coverage_prior_risk_reference_change AFTER INSERT OR DELETE OR UPDATE ON public.assurance_observation_coverage FOR EACH ROW EXECUTE FUNCTION public.invalidate_assurance_prior_risk_change();

--
-- Name: assurance_observation_decisions assurance_observation_decisions_assessment_signal; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER assurance_observation_decisions_assessment_signal AFTER INSERT OR DELETE OR UPDATE ON public.assurance_observation_decisions FOR EACH ROW EXECUTE FUNCTION public.signal_assessment_after_observation_decision();

--
-- Name: assurance_observation_decisions assurance_observation_decisions_prior_risk_reference_change; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER assurance_observation_decisions_prior_risk_reference_change AFTER INSERT OR DELETE OR UPDATE ON public.assurance_observation_decisions FOR EACH ROW EXECUTE FUNCTION public.invalidate_assurance_prior_risk_change();

--
-- Name: assurance_observations assurance_observations_prior_risk_reference_change; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER assurance_observations_prior_risk_reference_change AFTER INSERT OR DELETE OR UPDATE ON public.assurance_observations FOR EACH ROW EXECUTE FUNCTION public.invalidate_assurance_prior_risk_change();

--
-- Name: assurance_review_documents assurance_review_documents_prior_risk_reference_change; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER assurance_review_documents_prior_risk_reference_change AFTER INSERT OR DELETE OR UPDATE ON public.assurance_review_documents FOR EACH ROW EXECUTE FUNCTION public.invalidate_assurance_prior_risk_change();

--
-- Name: assurance_reviews assurance_reviews_prior_risk_reference_change; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER assurance_reviews_prior_risk_reference_change AFTER INSERT OR DELETE OR UPDATE ON public.assurance_reviews FOR EACH ROW EXECUTE FUNCTION public.invalidate_assurance_prior_risk_change();

--
-- Name: cost_baselines cost_baselines_assessment_signal; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER cost_baselines_assessment_signal AFTER INSERT OR DELETE OR UPDATE ON public.cost_baselines FOR EACH ROW EXECUTE FUNCTION public.signal_assessment_after_cost_baseline();

--
-- Name: cost_observations cost_observations_prior_risk_reference_change; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER cost_observations_prior_risk_reference_change AFTER INSERT OR DELETE OR UPDATE ON public.cost_observations FOR EACH ROW EXECUTE FUNCTION public.invalidate_assurance_prior_risk_change();

--
-- Name: document_chunks document_chunks_prior_risk_reference_change; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER document_chunks_prior_risk_reference_change AFTER INSERT OR DELETE OR UPDATE ON public.document_chunks FOR EACH ROW EXECUTE FUNCTION public.invalidate_assurance_prior_risk_change();

--
-- Name: documents documents_assessment_signal; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER documents_assessment_signal AFTER UPDATE OF confirmed_reporting_period, confirmed_evidence_role ON public.documents FOR EACH ROW WHEN (((old.confirmed_reporting_period IS DISTINCT FROM new.confirmed_reporting_period) OR (old.confirmed_evidence_role IS DISTINCT FROM new.confirmed_evidence_role))) EXECUTE FUNCTION public.signal_assessment_after_document_confirmation();

--
-- Name: documents documents_prior_risk_reference_change; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER documents_prior_risk_reference_change AFTER INSERT OR DELETE OR UPDATE OF id, project_id, title, file_name, file_size, mime_type, storage_bucket, storage_path, document_type, document_date, confirmed_document_type, confirmed_document_date, confirmed_evidence_role, confirmed_reporting_period, confirmed_workstream, content_hash, processing_status, assurance_observation_parser_version, assurance_observation_contract_version ON public.documents FOR EACH ROW EXECUTE FUNCTION public.invalidate_assurance_prior_risk_change();

--
-- Name: milestone_mappings milestone_mappings_assessment_signal; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER milestone_mappings_assessment_signal AFTER INSERT OR DELETE OR UPDATE ON public.milestone_mappings FOR EACH ROW EXECUTE FUNCTION public.signal_assessment_after_mapping();

--
-- Name: progress_rag_rules progress_rag_rules_assessment_signal; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER progress_rag_rules_assessment_signal AFTER INSERT OR DELETE OR UPDATE ON public.progress_rag_rules FOR EACH ROW EXECUTE FUNCTION public.signal_assessment_after_progress_rag_rule();

--
-- Name: progress_rag_rules progress_rag_rules_invalidate_results; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER progress_rag_rules_invalidate_results AFTER INSERT OR UPDATE ON public.progress_rag_rules FOR EACH ROW EXECUTE FUNCTION public.invalidate_progress_rag_rule_results();

--
-- Name: progress_rag_rules progress_rag_rules_lock_project_before_insert; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER progress_rag_rules_lock_project_before_insert BEFORE INSERT ON public.progress_rag_rules FOR EACH ROW EXECUTE FUNCTION public.lock_progress_rag_rule_project();

--
-- Name: progress_rag_rules progress_rag_rules_preserve_approved_versions; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER progress_rag_rules_preserve_approved_versions BEFORE DELETE OR UPDATE ON public.progress_rag_rules FOR EACH ROW EXECUTE FUNCTION public.guard_progress_rag_rule_version();

--
-- Name: risk_identity_mappings risk_identity_mappings_assessment_signal; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER risk_identity_mappings_assessment_signal AFTER INSERT OR DELETE OR UPDATE ON public.risk_identity_mappings FOR EACH ROW EXECUTE FUNCTION public.signal_assessment_after_mapping();

--
-- Name: risk_scale_mappings risk_scale_mappings_assessment_signal; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER risk_scale_mappings_assessment_signal AFTER INSERT OR DELETE OR UPDATE ON public.risk_scale_mappings FOR EACH ROW EXECUTE FUNCTION public.signal_assessment_after_mapping();

--
-- Name: wbs_mappings wbs_mappings_assessment_signal; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER wbs_mappings_assessment_signal AFTER INSERT OR DELETE OR UPDATE ON public.wbs_mappings FOR EACH ROW EXECUTE FUNCTION public.signal_assessment_after_mapping();

--
-- Name: ai_jobs ai_jobs_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_jobs
    ADD CONSTRAINT ai_jobs_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;

--
-- Name: ai_jobs ai_jobs_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_jobs
    ADD CONSTRAINT ai_jobs_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: anomalies anomalies_affected_fact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.anomalies
    ADD CONSTRAINT anomalies_affected_fact_id_fkey FOREIGN KEY (affected_fact_id) REFERENCES public.extracted_facts(id) ON DELETE SET NULL;

--
-- Name: anomalies anomalies_ai_job_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.anomalies
    ADD CONSTRAINT anomalies_ai_job_id_fkey FOREIGN KEY (ai_job_id) REFERENCES public.ai_jobs(id) ON DELETE SET NULL;

--
-- Name: anomalies anomalies_evidence_link_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.anomalies
    ADD CONSTRAINT anomalies_evidence_link_id_fkey FOREIGN KEY (evidence_link_id) REFERENCES public.evidence_links(id) ON DELETE SET NULL;

--
-- Name: anomalies anomalies_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.anomalies
    ADD CONSTRAINT anomalies_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: anomalies anomalies_reviewed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.anomalies
    ADD CONSTRAINT anomalies_reviewed_by_fkey FOREIGN KEY (reviewed_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

--
-- Name: assistant_interactions assistant_interactions_assurance_review_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assistant_interactions
    ADD CONSTRAINT assistant_interactions_assurance_review_id_fkey FOREIGN KEY (assurance_review_id) REFERENCES public.assurance_reviews(id) ON DELETE SET NULL;

--
-- Name: assistant_interactions assistant_interactions_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assistant_interactions
    ADD CONSTRAINT assistant_interactions_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: assistant_interactions assistant_interactions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assistant_interactions
    ADD CONSTRAINT assistant_interactions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

--
-- Name: assurance_actions assurance_actions_finding_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_actions
    ADD CONSTRAINT assurance_actions_finding_id_fkey FOREIGN KEY (finding_id) REFERENCES public.assurance_findings(id) ON DELETE SET NULL;

--
-- Name: assurance_actions assurance_actions_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_actions
    ADD CONSTRAINT assurance_actions_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: assurance_actions assurance_actions_review_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_actions
    ADD CONSTRAINT assurance_actions_review_id_fkey FOREIGN KEY (review_id) REFERENCES public.assurance_reviews(id) ON DELETE CASCADE;

--
-- Name: assurance_assessment_jobs assurance_assessment_jobs_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_assessment_jobs
    ADD CONSTRAINT assurance_assessment_jobs_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: assurance_assessment_snapshots assurance_assessment_snapshots_job_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_assessment_snapshots
    ADD CONSTRAINT assurance_assessment_snapshots_job_id_fkey FOREIGN KEY (job_id) REFERENCES public.assurance_assessment_jobs(id) ON DELETE SET NULL;

--
-- Name: assurance_assessment_snapshots assurance_assessment_snapshots_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_assessment_snapshots
    ADD CONSTRAINT assurance_assessment_snapshots_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: assurance_assessment_snapshots assurance_assessment_snapshots_superseded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_assessment_snapshots
    ADD CONSTRAINT assurance_assessment_snapshots_superseded_by_fkey FOREIGN KEY (superseded_by) REFERENCES public.assurance_assessment_snapshots(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED;

--
-- Name: assurance_findings assurance_findings_corrected_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_findings
    ADD CONSTRAINT assurance_findings_corrected_by_fkey FOREIGN KEY (corrected_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

--
-- Name: assurance_findings assurance_findings_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_findings
    ADD CONSTRAINT assurance_findings_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: assurance_findings assurance_findings_review_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_findings
    ADD CONSTRAINT assurance_findings_review_id_fkey FOREIGN KEY (review_id) REFERENCES public.assurance_reviews(id) ON DELETE CASCADE;

--
-- Name: assurance_observation_coverage assurance_observation_coverage_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_observation_coverage
    ADD CONSTRAINT assurance_observation_coverage_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;

--
-- Name: assurance_observation_coverage assurance_observation_coverage_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_observation_coverage
    ADD CONSTRAINT assurance_observation_coverage_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: assurance_observation_decisions assurance_observation_decisions_decided_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_observation_decisions
    ADD CONSTRAINT assurance_observation_decisions_decided_by_fkey FOREIGN KEY (decided_by) REFERENCES public.profiles(id) ON DELETE RESTRICT;

--
-- Name: assurance_observation_decisions assurance_observation_decisions_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_observation_decisions
    ADD CONSTRAINT assurance_observation_decisions_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;

--
-- Name: assurance_observation_decisions assurance_observation_decisions_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_observation_decisions
    ADD CONSTRAINT assurance_observation_decisions_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: assurance_observations assurance_observations_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_observations
    ADD CONSTRAINT assurance_observations_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;

--
-- Name: assurance_observations assurance_observations_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_observations
    ADD CONSTRAINT assurance_observations_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: assurance_progress_decisions assurance_progress_decisions_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_progress_decisions
    ADD CONSTRAINT assurance_progress_decisions_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: assurance_progress_decisions assurance_progress_decisions_review_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_progress_decisions
    ADD CONSTRAINT assurance_progress_decisions_review_id_fkey FOREIGN KEY (review_id) REFERENCES public.assurance_reviews(id) ON DELETE CASCADE;

--
-- Name: assurance_review_documents assurance_review_documents_added_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_review_documents
    ADD CONSTRAINT assurance_review_documents_added_by_fkey FOREIGN KEY (added_by) REFERENCES public.profiles(id) ON DELETE RESTRICT;

--
-- Name: assurance_review_documents assurance_review_documents_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_review_documents
    ADD CONSTRAINT assurance_review_documents_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;

--
-- Name: assurance_review_documents assurance_review_documents_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_review_documents
    ADD CONSTRAINT assurance_review_documents_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: assurance_review_documents assurance_review_documents_review_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_review_documents
    ADD CONSTRAINT assurance_review_documents_review_id_fkey FOREIGN KEY (review_id) REFERENCES public.assurance_reviews(id) ON DELETE CASCADE;

--
-- Name: assurance_reviews assurance_reviews_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_reviews
    ADD CONSTRAINT assurance_reviews_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE RESTRICT;

--
-- Name: assurance_reviews assurance_reviews_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_reviews
    ADD CONSTRAINT assurance_reviews_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: assurance_reviews assurance_reviews_reviewed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assurance_reviews
    ADD CONSTRAINT assurance_reviews_reviewed_by_fkey FOREIGN KEY (reviewed_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

--
-- Name: audit_events audit_events_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

--
-- Name: audit_events audit_events_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: cost_baselines cost_baselines_approved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cost_baselines
    ADD CONSTRAINT cost_baselines_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES public.profiles(id) ON DELETE RESTRICT;

--
-- Name: cost_baselines cost_baselines_observation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cost_baselines
    ADD CONSTRAINT cost_baselines_observation_id_fkey FOREIGN KEY (observation_id) REFERENCES public.cost_observations(id) ON DELETE SET NULL;

--
-- Name: cost_baselines cost_baselines_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cost_baselines
    ADD CONSTRAINT cost_baselines_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: cost_baselines cost_baselines_source_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cost_baselines
    ADD CONSTRAINT cost_baselines_source_document_id_fkey FOREIGN KEY (source_document_id) REFERENCES public.documents(id) ON DELETE SET NULL;

--
-- Name: cost_baselines cost_baselines_superseded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cost_baselines
    ADD CONSTRAINT cost_baselines_superseded_by_fkey FOREIGN KEY (superseded_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

--
-- Name: cost_observations cost_observations_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cost_observations
    ADD CONSTRAINT cost_observations_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;

--
-- Name: cost_observations cost_observations_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cost_observations
    ADD CONSTRAINT cost_observations_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: dashboard_critical_alerts dashboard_critical_alerts_ai_job_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dashboard_critical_alerts
    ADD CONSTRAINT dashboard_critical_alerts_ai_job_id_fkey FOREIGN KEY (ai_job_id) REFERENCES public.ai_jobs(id) ON DELETE SET NULL;

--
-- Name: dashboard_critical_alerts dashboard_critical_alerts_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dashboard_critical_alerts
    ADD CONSTRAINT dashboard_critical_alerts_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: dashboard_health_snapshots dashboard_health_snapshots_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dashboard_health_snapshots
    ADD CONSTRAINT dashboard_health_snapshots_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: document_chunks document_chunks_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_chunks
    ADD CONSTRAINT document_chunks_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;

--
-- Name: document_chunks document_chunks_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_chunks
    ADD CONSTRAINT document_chunks_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: document_extraction_groups document_extraction_groups_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_extraction_groups
    ADD CONSTRAINT document_extraction_groups_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;

--
-- Name: document_extraction_groups document_extraction_groups_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_extraction_groups
    ADD CONSTRAINT document_extraction_groups_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: document_summaries document_summaries_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_summaries
    ADD CONSTRAINT document_summaries_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: document_summary_sources document_summary_sources_document_chunk_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_summary_sources
    ADD CONSTRAINT document_summary_sources_document_chunk_id_fkey FOREIGN KEY (document_chunk_id) REFERENCES public.document_chunks(id) ON DELETE SET NULL;

--
-- Name: document_summary_sources document_summary_sources_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_summary_sources
    ADD CONSTRAINT document_summary_sources_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;

--
-- Name: document_summary_sources document_summary_sources_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_summary_sources
    ADD CONSTRAINT document_summary_sources_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: document_summary_sources document_summary_sources_summary_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_summary_sources
    ADD CONSTRAINT document_summary_sources_summary_id_fkey FOREIGN KEY (summary_id) REFERENCES public.document_summaries(id) ON DELETE CASCADE;

--
-- Name: document_upload_submissions document_upload_submissions_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_upload_submissions
    ADD CONSTRAINT document_upload_submissions_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE RESTRICT;

--
-- Name: document_upload_submissions document_upload_submissions_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_upload_submissions
    ADD CONSTRAINT document_upload_submissions_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: documents documents_confirmed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_confirmed_by_fkey FOREIGN KEY (confirmed_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

--
-- Name: documents documents_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: documents documents_submission_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_submission_id_fkey FOREIGN KEY (submission_id) REFERENCES public.document_upload_submissions(id) ON DELETE SET NULL;

--
-- Name: documents documents_uploader_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_uploader_id_fkey FOREIGN KEY (uploader_id) REFERENCES public.profiles(id) ON DELETE RESTRICT;

--
-- Name: evidence_links evidence_links_document_chunk_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.evidence_links
    ADD CONSTRAINT evidence_links_document_chunk_id_fkey FOREIGN KEY (document_chunk_id) REFERENCES public.document_chunks(id) ON DELETE SET NULL;

--
-- Name: evidence_links evidence_links_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.evidence_links
    ADD CONSTRAINT evidence_links_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;

--
-- Name: evidence_links evidence_links_extracted_fact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.evidence_links
    ADD CONSTRAINT evidence_links_extracted_fact_id_fkey FOREIGN KEY (extracted_fact_id) REFERENCES public.extracted_facts(id) ON DELETE CASCADE;

--
-- Name: evidence_links evidence_links_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.evidence_links
    ADD CONSTRAINT evidence_links_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: extracted_facts extracted_facts_corrected_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.extracted_facts
    ADD CONSTRAINT extracted_facts_corrected_by_fkey FOREIGN KEY (corrected_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

--
-- Name: extracted_facts extracted_facts_extraction_run_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.extracted_facts
    ADD CONSTRAINT extracted_facts_extraction_run_id_fkey FOREIGN KEY (extraction_run_id) REFERENCES public.extraction_runs(id) ON DELETE SET NULL;

--
-- Name: extracted_facts extracted_facts_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.extracted_facts
    ADD CONSTRAINT extracted_facts_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: extraction_runs extraction_runs_ai_job_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.extraction_runs
    ADD CONSTRAINT extraction_runs_ai_job_id_fkey FOREIGN KEY (ai_job_id) REFERENCES public.ai_jobs(id) ON DELETE SET NULL;

--
-- Name: extraction_runs extraction_runs_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.extraction_runs
    ADD CONSTRAINT extraction_runs_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;

--
-- Name: extraction_runs extraction_runs_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.extraction_runs
    ADD CONSTRAINT extraction_runs_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: milestone_mappings milestone_mappings_accepted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.milestone_mappings
    ADD CONSTRAINT milestone_mappings_accepted_by_fkey FOREIGN KEY (accepted_by) REFERENCES public.profiles(id) ON DELETE RESTRICT;

--
-- Name: milestone_mappings milestone_mappings_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.milestone_mappings
    ADD CONSTRAINT milestone_mappings_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

--
-- Name: milestone_mappings milestone_mappings_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.milestone_mappings
    ADD CONSTRAINT milestone_mappings_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: milestone_mappings milestone_mappings_superseded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.milestone_mappings
    ADD CONSTRAINT milestone_mappings_superseded_by_fkey FOREIGN KEY (superseded_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

--
-- Name: profiles profiles_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES public.app_users(id) ON DELETE CASCADE;

--
-- Name: progress_rag_rules progress_rag_rules_approved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.progress_rag_rules
    ADD CONSTRAINT progress_rag_rules_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES public.profiles(id) ON DELETE RESTRICT;

--
-- Name: progress_rag_rules progress_rag_rules_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.progress_rag_rules
    ADD CONSTRAINT progress_rag_rules_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: project_members project_members_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_members
    ADD CONSTRAINT project_members_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: project_members project_members_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_members
    ADD CONSTRAINT project_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

--
-- Name: projects projects_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: recommended_actions recommended_actions_ai_job_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recommended_actions
    ADD CONSTRAINT recommended_actions_ai_job_id_fkey FOREIGN KEY (ai_job_id) REFERENCES public.ai_jobs(id) ON DELETE SET NULL;

--
-- Name: recommended_actions recommended_actions_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recommended_actions
    ADD CONSTRAINT recommended_actions_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: recommended_actions recommended_actions_source_alert_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recommended_actions
    ADD CONSTRAINT recommended_actions_source_alert_id_fkey FOREIGN KEY (source_alert_id) REFERENCES public.dashboard_critical_alerts(id) ON DELETE SET NULL;

--
-- Name: recommended_actions recommended_actions_source_anomaly_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recommended_actions
    ADD CONSTRAINT recommended_actions_source_anomaly_id_fkey FOREIGN KEY (source_anomaly_id) REFERENCES public.anomalies(id) ON DELETE SET NULL;

--
-- Name: report_exports report_exports_exported_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.report_exports
    ADD CONSTRAINT report_exports_exported_by_fkey FOREIGN KEY (exported_by) REFERENCES public.profiles(id) ON DELETE RESTRICT;

--
-- Name: report_exports report_exports_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.report_exports
    ADD CONSTRAINT report_exports_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: report_exports report_exports_report_preview_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.report_exports
    ADD CONSTRAINT report_exports_report_preview_id_fkey FOREIGN KEY (report_preview_id) REFERENCES public.report_previews(id) ON DELETE CASCADE;

--
-- Name: report_previews report_previews_assurance_review_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.report_previews
    ADD CONSTRAINT report_previews_assurance_review_id_fkey FOREIGN KEY (assurance_review_id) REFERENCES public.assurance_reviews(id) ON DELETE SET NULL;

--
-- Name: report_previews report_previews_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.report_previews
    ADD CONSTRAINT report_previews_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE RESTRICT;

--
-- Name: report_previews report_previews_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.report_previews
    ADD CONSTRAINT report_previews_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: risk_identity_mappings risk_identity_mappings_accepted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_identity_mappings
    ADD CONSTRAINT risk_identity_mappings_accepted_by_fkey FOREIGN KEY (accepted_by) REFERENCES public.profiles(id) ON DELETE RESTRICT;

--
-- Name: risk_identity_mappings risk_identity_mappings_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_identity_mappings
    ADD CONSTRAINT risk_identity_mappings_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

--
-- Name: risk_identity_mappings risk_identity_mappings_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_identity_mappings
    ADD CONSTRAINT risk_identity_mappings_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: risk_identity_mappings risk_identity_mappings_superseded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_identity_mappings
    ADD CONSTRAINT risk_identity_mappings_superseded_by_fkey FOREIGN KEY (superseded_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

--
-- Name: risk_scale_mappings risk_scale_mappings_accepted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_scale_mappings
    ADD CONSTRAINT risk_scale_mappings_accepted_by_fkey FOREIGN KEY (accepted_by) REFERENCES public.profiles(id) ON DELETE RESTRICT;

--
-- Name: risk_scale_mappings risk_scale_mappings_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_scale_mappings
    ADD CONSTRAINT risk_scale_mappings_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

--
-- Name: risk_scale_mappings risk_scale_mappings_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_scale_mappings
    ADD CONSTRAINT risk_scale_mappings_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: risk_scale_mappings risk_scale_mappings_superseded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_scale_mappings
    ADD CONSTRAINT risk_scale_mappings_superseded_by_fkey FOREIGN KEY (superseded_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

--
-- Name: wbs_mappings wbs_mappings_accepted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wbs_mappings
    ADD CONSTRAINT wbs_mappings_accepted_by_fkey FOREIGN KEY (accepted_by) REFERENCES public.profiles(id) ON DELETE RESTRICT;

--
-- Name: wbs_mappings wbs_mappings_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wbs_mappings
    ADD CONSTRAINT wbs_mappings_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

--
-- Name: wbs_mappings wbs_mappings_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wbs_mappings
    ADD CONSTRAINT wbs_mappings_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

--
-- Name: wbs_mappings wbs_mappings_superseded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wbs_mappings
    ADD CONSTRAINT wbs_mappings_superseded_by_fkey FOREIGN KEY (superseded_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


-- ---------------------------------------------------------------------------
-- Idempotent demo seed (carried over from supabase/migrations/202606080002).
-- ---------------------------------------------------------------------------
insert into public.organizations (id, name)
values ('00000000-0000-4000-8000-000000000001', 'Alpha Infrastructure Program')
on conflict (id) do nothing;

insert into public.projects (id, organization_id, name, health_status)
values
  (
    '00000000-0000-4000-8000-000000000101',
    '00000000-0000-4000-8000-000000000001',
    'Alpha Infrastructure Program',
    'Amber'
  ),
  (
    '00000000-0000-4000-8000-000000000102',
    '00000000-0000-4000-8000-000000000001',
    'Beta Recovery Works',
    'Green'
  )
on conflict (id) do nothing;
