/*
 * Copyright 2026 Adobe. All rights reserved.
 * This file is licensed to you under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License. You may obtain a copy
 * of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under
 * the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
 * OF ANY KIND, either express or implied. See the License for the specific language
 * governing permissions and limitations under the License.
 */
import { parentPort, workerData } from 'worker_threads';
import { getDocumentProxy } from 'unpdf';

let pdf;
try {
  pdf = await getDocumentProxy(new Uint8Array(workerData.data), {
    isEvalSupported: false, useSystemFonts: false, verbosity: 0,
  });
  if (pdf.numPages > 40) {
    throw Error('Use a PDF with 40 pages or fewer; split larger documents first.');
  }
  const pages = [];
  let characters = 0;
  for (let number = 1; number <= pdf.numPages; number += 1) {
    // Sequential extraction bounds memory and preserves document order.
    // eslint-disable-next-line no-await-in-loop
    const page = await pdf.getPage(number);
    // eslint-disable-next-line no-await-in-loop
    const { items } = await page.getTextContent();
    const text = items.map((item) => `${item.str || ''}${item.hasEOL ? '\n' : ' '}`)
      .join('').replace(/[ \t]+\n/g, '\n').trim();
    characters += text.length;
    if (characters > 60000) {
      throw Error('This PDF contains more than 60,000 text characters. Split it into smaller documents first.');
    }
    pages.push({ number, text });
    page.cleanup();
  }
  if (!pages.some(({ text }) => text.trim())) {
    throw Error('This PDF has no extractable text. Scanned PDFs need OCR before import.');
  }
  parentPort.postMessage({
    totalPages: pdf.numPages,
    pages,
    warnings: pages.some(({ text }) => !text.trim())
      ? ['Some pages contain no extractable text. Check the original PDF for images or scanned content.'] : [],
  });
} catch (error) {
  let message = 'Cannot extract text from this PDF. Try a valid, unencrypted PDF.';
  if (error.name === 'PasswordException') {
    message = 'Password-protected PDFs are not supported. Export an unlocked copy first.';
  } else if (/^(Use a PDF|This PDF)/.test(error.message)) {
    message = error.message;
  }
  parentPort.postMessage({ error: message });
} finally {
  await pdf?.destroy();
}
