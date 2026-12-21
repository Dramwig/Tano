// SPDX-License-Identifier: Apache-2.0
const officeExtensions = new Set(['xls', 'xlsx', 'doc', 'docx', 'ppt', 'pptx']);

function pathExtension(pathOrName: string): string {
  return /\.([^.]+)$/.exec(pathOrName.trim())?.[1]?.toLowerCase() ?? '';
}

export function isReadableOfficePath(pathOrName: string): boolean {
  return officeExtensions.has(pathExtension(pathOrName));
}

export function isReadableOfficeOrPdfPath(pathOrName: string): boolean {
  const ext = pathExtension(pathOrName);
  return officeExtensions.has(ext) || ext === 'pdf';
}
