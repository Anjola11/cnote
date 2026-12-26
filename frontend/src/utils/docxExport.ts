import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  Table,
  TableRow,
  TableCell,
  WidthType,
  PageOrientation,
  BorderStyle,
  Footer,
  PageNumber,
  HeadingLevel,
  AlignmentType,
  ExternalHyperlink,
  ImageRun,
} from 'docx';
import { format } from 'date-fns';
import { formatHumanDate } from './dateFormat';
import { isSafeHttpUrl, isUploadedImageList, toWordSafeThumbnailUrl } from './imageUpload';
import type { Form, FormResponseItem, UploadedFormImage } from '../types/forms';

export const MAX_EMBEDDED_DOCX_IMAGES = 150;
const MAX_DOCX_THUMB_BYTES = 512 * 1024;

export interface DocxExportOptions {
  orientation: 'portrait' | 'landscape';
  margins: 'normal' | 'compact';
  includeTitle: boolean;
  includeMeta: boolean;
  includeIndex: boolean;
  includeTimestamp: boolean;
  includeResponseId: boolean;
  selectedFieldIds: string[];
  embedImages?: boolean;
}

export function formatCellValue(val: any, fieldType?: string): string {
  if (val === null || val === undefined || val === '') return '—';
  if (fieldType === 'image_upload' && isUploadedImageList(val)) {
    return val.map(item => `${item.filename}: ${item.url}`).join('\n');
  }
  if (Array.isArray(val)) {
    return val.length > 0 ? val.join(', ') : '—';
  }
  if (fieldType === 'date') {
    return formatHumanDate(String(val));
  }
  return String(val);
}

interface FetchedThumb {
  data: ArrayBuffer;
  type: 'jpg' | 'png';
  width: number;
  height: number;
}

function fitThumbnail(origW: number, origH: number, maxW = 110, maxH = 85): { width: number; height: number } {
  if (!origW || !origH) return { width: 90, height: 68 };
  const scale = Math.min(maxW / origW, maxH / origH, 1);
  return {
    width: Math.max(24, Math.round(origW * scale)),
    height: Math.max(24, Math.round(origH * scale)),
  };
}

async function fetchWordThumbnails(images: UploadedFormImage[]): Promise<Map<string, FetchedThumb>> {
  const uniqueByUrl = new Map<string, UploadedFormImage>();
  for (const img of images) {
    if (uniqueByUrl.size >= MAX_EMBEDDED_DOCX_IMAGES) break;
    if (isSafeHttpUrl(img.url) && !uniqueByUrl.has(img.url)) {
      uniqueByUrl.set(img.url, img);
    }
  }
  const entries = Array.from(uniqueByUrl.values());
  const results = new Map<string, FetchedThumb>();
  const concurrency = 4;
  let cursor = 0;

  async function worker() {
    while (cursor < entries.length) {
      const idx = cursor++;
      const img = entries[idx];
      // Always derive Word-safe JPEG from canonical img.url (never thumbnail_url containing f_auto)
      const thumbUrl = toWordSafeThumbnailUrl(img.url);
      if (!thumbUrl) continue;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetch(thumbUrl, { signal: controller.signal });
        if (!res.ok) continue;
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        let imgType: 'jpg' | 'png' | null = null;
        if (ct.includes('image/jpeg') || ct.includes('image/jpg')) imgType = 'jpg';
        else if (ct.includes('image/png')) imgType = 'png';
        if (!imgType) continue;

        const data = await res.arrayBuffer();
        if (data.byteLength === 0 || data.byteLength > MAX_DOCX_THUMB_BYTES) continue;

        const dims = fitThumbnail(img.width, img.height);
        results.set(img.url, { data, type: imgType, ...dims });
      } catch {
        // Fall back to clickable hyperlink if thumbnail cannot be fetched
      } finally {
        clearTimeout(timeoutId);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, () => worker()));
  return results;
}

function buildImageCellParagraphs(
  images: UploadedFormImage[],
  thumbMap: Map<string, FetchedThumb>,
  embedImages: boolean
): Paragraph[] {
  if (images.length === 0) {
    return [
      new Paragraph({
        children: [new TextRun({ text: '—', size: 17, font: 'Segoe UI', color: '334155' })],
      }),
    ];
  }

  const paragraphs: Paragraph[] = [];
  for (const img of images) {
    const thumb = embedImages ? thumbMap.get(img.url) : undefined;
    if (thumb) {
      paragraphs.push(
        new Paragraph({
          children: [
            new ImageRun({
              type: thumb.type,
              data: thumb.data,
              transformation: { width: thumb.width, height: thumb.height },
            }),
          ],
          spacing: { after: 40 },
        })
      );
    }
    const label = img.filename || 'View image';
    paragraphs.push(
      new Paragraph({
        children: isSafeHttpUrl(img.url)
          ? [
              new ExternalHyperlink({
                link: img.url,
                children: [
                  new TextRun({
                    text: label,
                    style: 'Hyperlink',
                    color: '4C3A94',
                    underline: {},
                    size: 16,
                    font: 'Segoe UI',
                  }),
                ],
              }),
            ]
          : [
              new TextRun({
                text: label,
                size: 16,
                font: 'Segoe UI',
                color: '334155',
              }),
            ],
        spacing: { after: 80 },
      })
    );
  }
  return paragraphs;
}

/**
 * Generates an authentic Microsoft Word (.docx) document containing a native table
 * with responses, configured page orientation (Portrait or Landscape), repeating
 * headers across pages, professional styling, and page numbering.
 */
export async function generateResponsesDocx(
  form: Form,
  responses: FormResponseItem[],
  options: DocxExportOptions
): Promise<Blob> {
  const isLandscape = options.orientation === 'landscape';

  // Standard A4 dimensions in DXA: width: 11906, height: 16838
  // Note: docx's internal createPageSize automatically swaps width and height
  // when orientation === PageOrientation.LANDSCAPE. Supplying already-swapped dimensions
  // results in double-swapping back to portrait. We therefore pass standard A4 dimensions.
  const pageWidth = 11906;
  const pageHeight = 16838;

  // Margin sizes in DXA:
  // Normal = 1 inch (1440 DXA); Compact = 0.5 inch (720 DXA)
  const marginSize = options.margins === 'compact' ? 720 : 1440;

  // Filter and order fields
  const activeFields = [...form.fields]
    .sort((a, b) => a.order - b.order)
    .filter(f => options.selectedFieldIds.includes(f.id));

  // Determine table columns
  interface TableCol {
    key: string;
    label: string;
    fieldType?: string;
    widthPercent?: number;
    getValue: (res: FormResponseItem, index: number) => string;
  }

  const columns: TableCol[] = [];

  if (options.includeIndex) {
    columns.push({
      key: 'index',
      label: '#',
      widthPercent: 6,
      getValue: (_res, index) => String(index + 1),
    });
  }

  if (options.includeResponseId) {
    columns.push({
      key: 'id',
      label: 'ID',
      widthPercent: 10,
      getValue: (res) => res.id.slice(0, 8),
    });
  }

  if (options.includeTimestamp) {
    columns.push({
      key: 'submitted_at',
      label: 'Submitted At',
      widthPercent: 14,
      getValue: (res) => {
        try {
          return format(new Date(res.submitted_at), 'yyyy-MM-dd HH:mm');
        } catch {
          return res.submitted_at || '—';
        }
      },
    });
  }

  activeFields.forEach(field => {
    columns.push({
      key: field.id,
      label: field.label || 'Untitled Field',
      fieldType: field.type,
      getValue: (res) => {
        const answer = res.answers.find(a => a.field_id === field.id);
        return formatCellValue(answer?.value, field.type);
      },
    });
  });

  // Calculate cell widths proportionally so they always sum to exactly 100%
  const fixedCols = columns.filter(c => c.widthPercent !== undefined);
  const remainingCols = columns.filter(c => c.widthPercent === undefined);
  if (remainingCols.length === 0 && fixedCols.length > 0) {
    const rawTotal = fixedCols.reduce((s, c) => s + (c.widthPercent || 0), 0) || 1;
    let allocated = 0;
    fixedCols.forEach((col, i) => {
      if (i === fixedCols.length - 1) {
        col.widthPercent = Math.max(1, 100 - allocated);
      } else {
        col.widthPercent = Math.max(1, Math.round(((col.widthPercent || 0) / rawTotal) * 100));
        allocated += col.widthPercent;
      }
    });
  } else {
    const maxFixedBudget = Math.min(35, 100 - remainingCols.length * 6);
    const rawFixedTotal = fixedCols.reduce((sum, c) => sum + (c.widthPercent || 0), 0);
    const scale = rawFixedTotal > maxFixedBudget && rawFixedTotal > 0 ? maxFixedBudget / rawFixedTotal : 1;

    let fixedAllocated = 0;
    fixedCols.forEach(col => {
      const scaled = Math.max(3, Math.round((col.widthPercent || 0) * scale));
      col.widthPercent = scaled;
      fixedAllocated += scaled;
    });

    const leftover = Math.max(remainingCols.length, 100 - fixedAllocated);
    const baseEach = Math.floor(leftover / remainingCols.length);
    let remainder = leftover - baseEach * remainingCols.length;
    remainingCols.forEach(col => {
      col.widthPercent = baseEach + (remainder > 0 ? 1 : 0);
      if (remainder > 0) remainder -= 1;
    });
  }

  // Border style for cells
  const cellBorder = {
    style: BorderStyle.SINGLE,
    size: 1,
    color: 'CBD5E1', // slate-300
  };

  const bordersConfig = {
    top: cellBorder,
    bottom: cellBorder,
    left: cellBorder,
    right: cellBorder,
  };

  const cellMargins = {
    top: 100, // in DXA (~5pt)
    bottom: 100,
    left: 140, // in DXA (~7pt)
    right: 140,
  };

  // Header row
  const headerRow = new TableRow({
    tableHeader: true, // Native Word feature: repeats header row on every new page!
    cantSplit: true,
    children: columns.map(col => new TableCell({
      width: { size: col.widthPercent || 10, type: WidthType.PERCENTAGE },
      shading: { fill: 'F1F5F9' }, // Light slate header background
      margins: cellMargins,
      borders: bordersConfig,
      children: [
        new Paragraph({
          children: [
            new TextRun({
              text: col.label,
              bold: true,
              size: 18, // 9pt (half-points)
              font: 'Segoe UI',
              color: '0F172A', // slate-900
            }),
          ],
        }),
      ],
    })),
  });

  // Pre-index each response's answers into a Map for O(1) cell lookup during table rendering
  const answerMapsByResponse = new Map<string, Map<string, any>>();
  for (const res of responses) {
    const map = new Map<string, any>();
    for (const ans of res.answers) {
      map.set(ans.field_id, ans.value);
    }
    answerMapsByResponse.set(res.id, map);
  }
  const sysColCount =
    (options.includeIndex ? 1 : 0) +
    (options.includeResponseId ? 1 : 0) +
    (options.includeTimestamp ? 1 : 0);

  // Pre-fetch Word-safe JPEG thumbnails when user opted to embed images
  let thumbMap = new Map<string, FetchedThumb>();
  if (options.embedImages) {
    const allImages: UploadedFormImage[] = [];
    for (const res of responses) {
      const ansMap = answerMapsByResponse.get(res.id);
      if (!ansMap) continue;
      for (const field of activeFields) {
        if (field.type === 'image_upload') {
          const val = ansMap.get(field.id);
          if (isUploadedImageList(val)) {
            allImages.push(...val);
          }
        }
      }
    }
    if (allImages.length > 0) {
      thumbMap = await fetchWordThumbnails(allImages);
    }
  }

  // Data rows
  const dataRows = responses.map((res, index) => {
    const isEven = index % 2 === 1;
    const ansMap = answerMapsByResponse.get(res.id);
    return new TableRow({
      cantSplit: true, // Prevents row from being split across page boundaries
      children: columns.map((col, colIdx) => {
        const rawVal = colIdx >= sysColCount ? ansMap?.get(col.key) : undefined;
        const children =
          colIdx >= sysColCount && col.fieldType === 'image_upload' && isUploadedImageList(rawVal)
            ? buildImageCellParagraphs(rawVal, thumbMap, Boolean(options.embedImages))
            : [
                new Paragraph({
                  children: [
                    new TextRun({
                      text:
                        colIdx < sysColCount
                          ? col.getValue(res, index)
                          : formatCellValue(rawVal, col.fieldType),
                      size: 17, // 8.5pt
                      font: 'Segoe UI',
                      color: '334155', // slate-700
                    }),
                  ],
                }),
              ];
        return new TableCell({
          width: { size: col.widthPercent || 10, type: WidthType.PERCENTAGE },
          shading: isEven ? { fill: 'F8FAFC' } : undefined, // subtle zebra stripe
          margins: cellMargins,
          borders: bordersConfig,
          children,
        });
      }),
    });
  });

  // Native Word Table instance
  const responsesTable = new Table({
    width: {
      size: 100,
      type: WidthType.PERCENTAGE,
    },
    rows: [headerRow, ...dataRows],
  });

  // Section children (Title, metadata, table)
  const sectionChildren: any[] = [];

  if (options.includeTitle) {
    sectionChildren.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        children: [
          new TextRun({
            text: form.title || 'Form Responses',
            bold: true,
            size: 32, // 16pt
            font: 'Segoe UI',
            color: '0F172A',
          }),
        ],
        spacing: { after: 120 },
      })
    );

    if (form.description) {
      sectionChildren.push(
        new Paragraph({
          children: [
            new TextRun({
              text: form.description,
              size: 20, // 10pt
              font: 'Segoe UI',
              color: '64748B',
              italics: true,
            }),
          ],
          spacing: { after: 140 },
        })
      );
    }
  }

  if (options.includeMeta) {
    sectionChildren.push(
      new Paragraph({
        children: [
          new TextRun({
            text: `Exported on: ${format(new Date(), 'PPP p')}   |   Total Responses: ${responses.length}   |   Columns: ${columns.length}`,
            size: 18, // 9pt
            font: 'Segoe UI',
            color: '64748B',
          }),
        ],
        spacing: { after: 240 },
      })
    );
  }

  sectionChildren.push(responsesTable);

  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            size: {
              orientation: isLandscape ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT,
              width: pageWidth,
              height: pageHeight,
            },
            margin: {
              top: marginSize,
              right: marginSize,
              bottom: marginSize,
              left: marginSize,
            },
          },
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [
                  new TextRun({
                    text: 'Page ',
                    size: 16,
                    color: '94A3B8',
                    font: 'Segoe UI',
                  }),
                  new TextRun({
                    children: [PageNumber.CURRENT],
                    size: 16,
                    color: '94A3B8',
                    font: 'Segoe UI',
                  }),
                  new TextRun({
                    text: ' of ',
                    size: 16,
                    color: '94A3B8',
                    font: 'Segoe UI',
                  }),
                  new TextRun({
                    children: [PageNumber.TOTAL_PAGES],
                    size: 16,
                    color: '94A3B8',
                    font: 'Segoe UI',
                  }),
                ],
              }),
            ],
          }),
        },
        children: sectionChildren,
      },
    ],
  });

  return await Packer.toBlob(doc);
}
