import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/** Keys of project-defined task types and priorities */
const SCHEMA_KEY_RE = /^[A-Z][A-Z0-9_]{0,23}$/;

export class CreateWorkProjectDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @IsString()
  @IsOptional()
  @Matches(/^[A-Za-z][A-Za-z0-9]{1,9}$/, {
    message: 'Key must be 2–10 letters or numbers, starting with a letter.',
  })
  key_prefix?: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsString()
  @IsOptional()
  @MaxLength(24)
  color?: string;

  /** Sprints mode (backlog, sprints, story points). Defaults to true. */
  @IsBoolean()
  @IsOptional()
  sprints_enabled?: boolean;
}

export class CreateWorkStatusDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name: string;

  @IsIn(['TODO', 'IN_PROGRESS', 'DONE', 'BLOCKED'])
  @IsOptional()
  category?: 'TODO' | 'IN_PROGRESS' | 'DONE' | 'BLOCKED';

  @IsString()
  @IsOptional()
  @MaxLength(24)
  color?: string;

  @IsInt()
  @Min(0)
  @IsOptional()
  wip_limit?: number | null;

  @IsArray()
  @IsOptional()
  allowed_next_status_ids?: string[] | null;

  @IsBoolean()
  @IsOptional()
  require_resolution?: boolean;
}

export class UpdateWorkStatusDto {
  @IsString()
  @IsOptional()
  @MaxLength(80)
  name?: string;

  @IsIn(['TODO', 'IN_PROGRESS', 'DONE', 'BLOCKED'])
  @IsOptional()
  category?: 'TODO' | 'IN_PROGRESS' | 'DONE' | 'BLOCKED';

  @IsString()
  @IsOptional()
  @MaxLength(24)
  color?: string;

  @IsInt()
  @Min(0)
  @IsOptional()
  position?: number;

  @IsInt()
  @Min(0)
  @IsOptional()
  wip_limit?: number | null;

  @IsArray()
  @IsOptional()
  allowed_next_status_ids?: string[] | null;

  @IsBoolean()
  @IsOptional()
  require_resolution?: boolean;
}

export class CreateCustomFieldDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  label: string;

  @IsIn(['TEXT', 'NUMBER', 'SELECT', 'MULTI_SELECT', 'DATE', 'BOOLEAN', 'URL'])
  field_type:
    | 'TEXT'
    | 'NUMBER'
    | 'SELECT'
    | 'MULTI_SELECT'
    | 'DATE'
    | 'BOOLEAN'
    | 'URL';

  @IsArray()
  @IsOptional()
  options?: Array<{ label: string; value: string; color?: string }>;

  @IsBoolean()
  @IsOptional()
  is_required?: boolean;

  @IsBoolean()
  @IsOptional()
  show_on_card?: boolean;
}

export class CreateWorkTaskDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsUUID()
  @IsOptional()
  status_id?: string;

  @IsUUID()
  @IsOptional()
  parent_task_id?: string;

  /** A type key from the project's task types */
  @Matches(SCHEMA_KEY_RE)
  @IsOptional()
  task_type?: string;

  /** A priority key from the project's priorities */
  @Matches(SCHEMA_KEY_RE)
  @IsOptional()
  priority?: string;

  @IsUUID()
  @IsOptional()
  assignee_id?: string | null;

  @IsString()
  @IsOptional()
  due_date?: string | null;

  @IsString()
  @IsOptional()
  start_date?: string | null;

  @IsUUID()
  @IsOptional()
  sprint_id?: string | null;

  @IsUUID()
  @IsOptional()
  epic_id?: string | null;

  @IsInt()
  @Min(0)
  @IsOptional()
  story_points?: number | null;

  @IsBoolean()
  @IsOptional()
  is_triage?: boolean;

  @IsArray()
  @IsOptional()
  labels?: string[];

  @IsObject()
  @IsOptional()
  custom_values?: Record<string, unknown>;

  /** Fills unset fields from this template and adds its sub-items. */
  @IsUUID()
  @IsOptional()
  template_id?: string;
}

export class WorkRecurrenceDto {
  @IsIn(['DAILY', 'WEEKLY', 'MONTHLY'])
  frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY';

  @IsInt()
  @Min(1)
  @Max(365)
  @IsOptional()
  interval?: number;

  @IsArray()
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  @IsOptional()
  weekdays?: number[];

  @IsDateString({ strict: false })
  @IsOptional()
  end_date?: string | null;
}

export class UpdateWorkTaskDto {
  @IsString()
  @IsOptional()
  @MaxLength(255)
  title?: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsUUID()
  @IsOptional()
  status_id?: string;

  /** A type key from the project's task types */
  @Matches(SCHEMA_KEY_RE)
  @IsOptional()
  task_type?: string;

  /** A priority key from the project's priorities */
  @Matches(SCHEMA_KEY_RE)
  @IsOptional()
  priority?: string;

  @IsUUID()
  @IsOptional()
  assignee_id?: string | null;

  @IsString()
  @IsOptional()
  due_date?: string | null;

  @IsString()
  @IsOptional()
  start_date?: string | null;

  @IsUUID()
  @IsOptional()
  sprint_id?: string | null;

  @IsUUID()
  @IsOptional()
  epic_id?: string | null;

  @IsInt()
  @Min(0)
  @IsOptional()
  story_points?: number | null;

  @IsString()
  @IsOptional()
  @MaxLength(64)
  resolution?: string | null;

  @IsBoolean()
  @IsOptional()
  is_triage?: boolean;

  @IsNumber()
  @IsOptional()
  position?: number;

  @IsBoolean()
  @IsOptional()
  is_flagged?: boolean;

  /** Set a repeat rule, or null to stop repeating. Top-level tasks only. */
  @ValidateNested()
  @Type(() => WorkRecurrenceDto)
  @IsOptional()
  recurrence?: WorkRecurrenceDto | null;

  @IsArray()
  @IsOptional()
  labels?: string[];

  @IsObject()
  @IsOptional()
  custom_values?: Record<string, unknown>;
}

export class AddWorkCommentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  body: string;

  @IsBoolean()
  @IsOptional()
  is_internal?: boolean;
}

export class CreateSprintDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @IsString()
  @IsOptional()
  goal?: string;

  @IsString()
  @IsOptional()
  start_date?: string;

  @IsString()
  @IsOptional()
  end_date?: string;
}

export class CreateTaskLinkDto {
  @IsUUID()
  target_task_id: string;

  @IsIn(['BLOCKS', 'IS_BLOCKED_BY', 'RELATES_TO', 'DUPLICATES'])
  link_type: 'BLOCKS' | 'IS_BLOCKED_BY' | 'RELATES_TO' | 'DUPLICATES';
}

export class CreateAutomationRuleDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @IsIn(['ON_STATUS_CHANGE', 'ON_TASK_CREATED', 'ON_ALL_SUBITEMS_DONE'])
  trigger_type: 'ON_STATUS_CHANGE' | 'ON_TASK_CREATED' | 'ON_ALL_SUBITEMS_DONE';

  @IsObject()
  @IsOptional()
  conditions?: Record<string, unknown>;

  @IsObject()
  @IsOptional()
  actions?: Record<string, unknown>;
}

export class CreateSpacePageDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(180)
  title: string;

  @IsString()
  @IsOptional()
  content?: string;

  @IsUUID()
  @IsOptional()
  parent_page_id?: string | null;
}

export class UpdateSpacePageDto {
  @IsString()
  @IsOptional()
  @MaxLength(180)
  title?: string;

  @IsString()
  @IsOptional()
  content?: string;

  @IsBoolean()
  @IsOptional()
  is_verified?: boolean;

  /** Move the page: null puts it at the top level */
  @IsUUID()
  @IsOptional()
  parent_page_id?: string | null;

  @IsNumber()
  @IsOptional()
  position?: number;
}

export class LogWorkTimeDto {
  @IsInt()
  @Min(1)
  minutes: number;

  @IsBoolean()
  @IsOptional()
  is_billable?: boolean;

  @IsString()
  @IsOptional()
  note?: string;
}

export class CreateSavedFilterDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  query: string;

  @IsOptional()
  @IsBoolean()
  is_shared?: boolean;
}

export class UpdateSavedFilterDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsBoolean()
  is_shared?: boolean;
}

export class CreateTaskAttachmentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  file_name: string;

  @IsString()
  @IsNotEmpty()
  file_url: string;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  mime_type?: string;

  @IsInt()
  @Min(0)
  @IsOptional()
  file_size?: number;
}

export class InboundEmailTicketDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  subject: string;

  @IsString()
  @IsOptional()
  body?: string;

  @IsString()
  @IsOptional()
  from?: string;
}

export class UpdateWorkProjectDto {
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  @MaxLength(120)
  name?: string;

  /** Renames every task key (WEB-12 → SITE-12); old keys keep resolving */
  @IsString()
  @IsOptional()
  @Matches(/^[A-Za-z][A-Za-z0-9]{1,9}$/, {
    message: 'Key must be 2–10 letters or numbers, starting with a letter.',
  })
  key_prefix?: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsString()
  @IsOptional()
  @MaxLength(24)
  color?: string;

  @IsIn(['ON_TRACK', 'AT_RISK', 'OFF_TRACK'])
  @IsOptional()
  health_status?: 'ON_TRACK' | 'AT_RISK' | 'OFF_TRACK';

  @IsUUID()
  @IsOptional()
  owner_id?: string;

  @IsBoolean()
  @IsOptional()
  sprints_enabled?: boolean;

  /** Weekly limit per person in the workload view (points or tasks). */
  @IsInt()
  @Min(1)
  @Max(500)
  @IsOptional()
  workload_capacity?: number;

  /** Client project whose timesheet gets this board's logged time; null unlinks. */
  @IsUUID()
  @IsOptional()
  client_project_id?: string | null;
}

export class UpdateSprintDto {
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  @MaxLength(120)
  name?: string;

  @IsString()
  @IsOptional()
  goal?: string | null;

  @IsString()
  @IsOptional()
  start_date?: string | null;

  @IsString()
  @IsOptional()
  end_date?: string | null;
}

export class UpdateAutomationRuleDto {
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  @MaxLength(120)
  name?: string;

  @IsBoolean()
  @IsOptional()
  is_enabled?: boolean;

  @IsObject()
  @IsOptional()
  conditions?: Record<string, unknown>;

  @IsObject()
  @IsOptional()
  actions?: Record<string, unknown>;
}

export class UpdateWorkCommentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  body: string;

  @IsBoolean()
  @IsOptional()
  is_internal?: boolean;
}

/** Most tasks one bulk request may change */
export const WORK_BULK_LIMIT = 200;

export class BulkUpdateWorkTasksDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(WORK_BULK_LIMIT)
  @IsUUID('all', { each: true })
  task_ids: string[];

  @ValidateNested()
  @Type(() => UpdateWorkTaskDto)
  patch: UpdateWorkTaskDto;
}

export class BulkDeleteWorkTasksDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(WORK_BULK_LIMIT)
  @IsUUID('all', { each: true })
  task_ids: string[];
}

// ─── Task templates ──────────────────────────────────────────────────────────

export class CreateTaskTemplateDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title: string;

  @IsString()
  @IsOptional()
  @MaxLength(20000)
  description?: string;

  /** A type key from the project's task types */
  @Matches(SCHEMA_KEY_RE)
  @IsOptional()
  task_type?: string;

  /** A priority key from the project's priorities */
  @Matches(SCHEMA_KEY_RE)
  @IsOptional()
  priority?: string;

  @IsInt()
  @Min(0)
  @IsOptional()
  story_points?: number | null;

  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  @IsOptional()
  labels?: string[];

  /** Titles of the sub-items each new task gets. */
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(255, { each: true })
  @IsOptional()
  sub_items?: string[];
}

export class UpdateTaskTemplateDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  @IsOptional()
  name?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  @IsOptional()
  title?: string;

  @IsString()
  @IsOptional()
  @MaxLength(20000)
  description?: string;

  /** A type key from the project's task types */
  @Matches(SCHEMA_KEY_RE)
  @IsOptional()
  task_type?: string;

  /** A priority key from the project's priorities */
  @Matches(SCHEMA_KEY_RE)
  @IsOptional()
  priority?: string;

  @IsInt()
  @Min(0)
  @IsOptional()
  story_points?: number | null;

  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  @IsOptional()
  labels?: string[];

  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(255, { each: true })
  @IsOptional()
  sub_items?: string[];
}

/** Saves an existing task (and its sub-items) as a template. */
export class SaveTaskAsTemplateDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name: string;
}

// ─── Watchers ────────────────────────────────────────────────────────────────

export class AddWatcherDto {
  @IsUUID()
  user_id: string;
}

// ─── Customization ───────────────────────────────────────────────────────────

export class WorkTypeDefDto {
  @Matches(SCHEMA_KEY_RE)
  key: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  label: string;

  @Matches(/^#[0-9a-fA-F]{6}$/)
  color: string;

  @IsString()
  @MaxLength(32)
  icon: string;

  @IsBoolean()
  @IsOptional()
  archived?: boolean;
}

export class WorkPriorityDefDto {
  @Matches(SCHEMA_KEY_RE)
  key: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  label: string;

  @Matches(/^#[0-9a-fA-F]{6}$/)
  color: string;

  @IsString()
  @MaxLength(32)
  icon: string;

  @IsBoolean()
  @IsOptional()
  is_default?: boolean;
}

export class WorkTabSettingsDto {
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  hidden: string[];

  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  order: string[];

  @IsString()
  default_tab: string;
}

/**
 * Project-wide customization. Lists are sent whole. Removing a type or
 * priority that tasks still use needs a replacement in *_replacements
 * (old key → new key); those tasks and templates are moved to it.
 */
export class UpdateWorkCustomizationDto {
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => WorkTypeDefDto)
  @IsOptional()
  task_types?: WorkTypeDefDto[];

  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => WorkPriorityDefDto)
  @IsOptional()
  priorities?: WorkPriorityDefDto[];

  @ValidateNested()
  @Type(() => WorkTabSettingsDto)
  @IsOptional()
  tab_settings?: WorkTabSettingsDto;

  @IsObject()
  @IsOptional()
  type_replacements?: Record<string, string>;

  @IsObject()
  @IsOptional()
  priority_replacements?: Record<string, string>;
}

export class WorkListColumnDto {
  /** Built-in column id or "cf:<custom field key>" */
  @IsString()
  @MaxLength(80)
  key: string;

  @IsInt()
  @Min(40)
  @Max(800)
  @IsOptional()
  width?: number;
}

/**
 * One person's layout for one project. Every key is optional; a PUT merges
 * the keys it sends into what is stored, and null removes a key.
 */
export class WorkUserPreferencesDto {
  @IsArray()
  @ArrayMaxSize(40)
  @IsString({ each: true })
  @IsOptional()
  card_fields?: string[] | null;

  @IsString()
  @MaxLength(40)
  @IsOptional()
  board_group?: string | null;

  @IsString()
  @MaxLength(40)
  @IsOptional()
  list_group?: string | null;

  @IsString()
  @MaxLength(40)
  @IsOptional()
  list_sort?: string | null;

  /** Visible List columns in display order */
  @IsArray()
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => WorkListColumnDto)
  @IsOptional()
  list_columns?: WorkListColumnDto[] | null;

  /** Overrides the project's default tab for this person */
  @IsString()
  @MaxLength(40)
  @IsOptional()
  default_tab?: string | null;
}
