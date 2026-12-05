import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { PERMISSIONS as P, issueLetterSchema, letterDesignPreviewSchema, letterDesignSchema, letterPreviewSchema, letterTemplateSchema, type IssueLetterInput, type LetterDesign, type LetterTemplateInput } from '@hrms/shared';
import { z } from 'zod';
import { Audit, RequireAny, RequireModule } from '../../common/decorators';
import { zp } from '../../common/zod.pipe';
import { LettersService } from './letters.service';

const registerQuery = z.object({ search: z.string().trim().max(100).optional(), employeeId: z.uuid().optional() });
const draftQuery = z.object({ templateId: z.uuid(), employeeId: z.uuid() });

/**
 * HR letters & emails. The whole controller needs the HR_LETTERS module in the company's plan: without it every
 * endpoint answers 403 (MODULE_NOT_IN_PLAN), whatever the role. Issuing and templates need the letter permissions
 * (Company Admin, HR and Operations by default); employees can only fetch their own letters.
 */
@RequireModule('HR_LETTERS')
@Controller('letters')
export class LettersController {
  constructor(private readonly svc: LettersService) {}

  @Get('templates')
  @RequireAny(P.LETTERS_ISSUE, P.LETTERS_TEMPLATES_MANAGE)
  templates() {
    return this.svc.templates();
  }

  @Post('templates')
  @RequireAny(P.LETTERS_TEMPLATES_MANAGE)
  @Audit('letter.template_created', 'letter_template')
  createTemplate(@Body(zp(letterTemplateSchema)) body: LetterTemplateInput) {
    return this.svc.createTemplate(body);
  }

  @Put('templates/:id')
  @RequireAny(P.LETTERS_TEMPLATES_MANAGE)
  @Audit('letter.template_updated', 'letter_template')
  updateTemplate(@Param('id', ParseUUIDPipe) id: string, @Body(zp(letterTemplateSchema)) body: LetterTemplateInput) {
    return this.svc.updateTemplate(id, body);
  }

  @Post('templates/:id/reset')
  @RequireAny(P.LETTERS_TEMPLATES_MANAGE)
  @Audit('letter.template_reset', 'letter_template')
  resetTemplate(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.resetTemplate(id);
  }

  @Delete('templates/:id')
  @RequireAny(P.LETTERS_TEMPLATES_MANAGE)
  @Audit('letter.template_deleted', 'letter_template')
  deleteTemplate(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.deleteTemplate(id);
  }

  /** Letterhead design used for every new letter PDF (Settings → HR letters). */
  @Get('design')
  @RequireAny(P.LETTERS_ISSUE, P.LETTERS_TEMPLATES_MANAGE, P.TENANT_SETTINGS)
  design() {
    return this.svc.design();
  }

  @Put('design')
  @RequireAny(P.LETTERS_TEMPLATES_MANAGE, P.TENANT_SETTINGS)
  @Audit('letter.design_updated', 'tenant')
  saveDesign(@Body(zp(letterDesignSchema)) body: LetterDesign) {
    return this.svc.saveDesign(body);
  }

  @Post('design/preview')
  @RequireAny(P.LETTERS_TEMPLATES_MANAGE, P.TENANT_SETTINGS)
  async previewDesign(@Body(zp(letterDesignPreviewSchema)) body: { design: LetterDesign }) {
    const pdf = await this.svc.previewDesign(body.design);
    return new StreamableFile(pdf, { type: 'application/pdf', disposition: 'inline; filename="letter-design-preview.pdf"' });
  }

  /** Template + employee: texts with everything known filled in, and the fields still to complete. */
  @Get('draft')
  @RequireAny(P.LETTERS_ISSUE)
  draft(@Query(zp(draftQuery)) q: z.infer<typeof draftQuery>) {
    return this.svc.draft(q.templateId, q.employeeId);
  }

  /** PDF preview of the edited letter; nothing is saved or sent. */
  @Post('preview')
  @RequireAny(P.LETTERS_ISSUE)
  async preview(@Body(zp(letterPreviewSchema)) body: z.infer<typeof letterPreviewSchema>) {
    const pdf = await this.svc.preview(body);
    return new StreamableFile(pdf, { type: 'application/pdf', disposition: 'inline; filename="letter-preview.pdf"' });
  }

  @Post('issue')
  @RequireAny(P.LETTERS_ISSUE)
  @Audit('letter.issued', 'issued_letter')
  issue(@Body(zp(issueLetterSchema)) body: IssueLetterInput) {
    return this.svc.issue(body);
  }

  /** The company's issued-letter register. */
  @Get('issued')
  @RequireAny(P.LETTERS_ISSUE)
  register(@Query(zp(registerQuery)) q: z.infer<typeof registerQuery>) {
    return this.svc.register(q);
  }

  @Get('summary')
  @RequireAny(P.LETTERS_ISSUE)
  summary() {
    return this.svc.summary();
  }

  /** Letters issued to me. */
  @Get('mine')
  mine() {
    return this.svc.mine();
  }

  @Get('issued/:id/pdf')
  pdf(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.pdf(id);
  }

  @Post('issued/:id/retry-email')
  @RequireAny(P.LETTERS_ISSUE)
  @Audit('letter.email_retried', 'issued_letter')
  retry(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.retryEmail(id);
  }
}
