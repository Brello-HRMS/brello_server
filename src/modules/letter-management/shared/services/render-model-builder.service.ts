import { Injectable } from '@nestjs/common';
import type {
  LetterBlock,
  RenderModel,
  SalaryTableModel,
  SignatoryModel,
} from '../interfaces/render-model.interface';
import { resolveBlocks, splitBlocks } from '../utils/blocks';

export interface TemplateContent {
  heading?: string | null;
  /** Ordered body. When absent/empty, paragraphs then bullet_list are used. */
  blocks?: LetterBlock[] | null;
  paragraphs: string[];
  bullet_list: string[];
  include_salary_table: boolean;
}

/**
 * Pure transformation: template content + resolved variables + snapshots →
 * a renderable model. No database access, no side effects — used identically
 * by template preview and real letter generation so the two can never drift.
 */
@Injectable()
export class RenderModelBuilderService {
  substitute(
    text: string,
    values: Record<string, string>,
    preserveUnknown = false,
  ): string {
    return text.replace(
      /\{\{(\w+)\}\}/g,
      (_match, key: string) =>
        values[key] ?? (preserveUnknown ? `{{${key}}}` : ''),
    );
  }

  build(
    template: TemplateContent,
    values: Record<string, string>,
    salaryTable: SalaryTableModel | null,
    signatory: SignatoryModel | null,
    options?: { preserveUnknown?: boolean },
  ): RenderModel {
    const preserveUnknown = options?.preserveUnknown ?? false;
    const blocks = resolveBlocks(template).map((block) => ({
      type: block.type,
      text: this.substitute(block.text, values, preserveUnknown),
    }));
    const { paragraphs, bullet_list } = splitBlocks(blocks);
    return {
      heading: template.heading
        ? this.substitute(template.heading, values, preserveUnknown)
        : '',
      blocks,
      paragraphs,
      bulletList: bullet_list,
      salaryTable: template.include_salary_table ? salaryTable : null,
      signatory,
    };
  }
}
