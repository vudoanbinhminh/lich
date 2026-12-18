/**
 * ============================================================================
 * GOOGLE APPS SCRIPT — TỰ ĐỘNG GHI BẢNG ĐIỂM CUỐI THÁNG (IHOS & TW)
 * Kết nối trực tiếp từ Web App "Lịch làm việc — By Bình Minh"
 * File đích: 2026 TW, IHOS DANH GIA NHAN VIEN ONB
 * ============================================================================
 * HƯỚNG DẪN TRIỂN KHAI (2 PHÚT — KHÔNG CẦN GOOGLE DUYỆT):
 * 1. Mở https://script.google.com → Dự án mới (New Project) → đặt tên "Ghi Bang Diem".
 * 2. Xóa code mặc định, dán toàn bộ nội dung tệp này vào Code.gs → nhấn Lưu (Ctrl+S).
 * 3. Nhấn "Triển khai" (Deploy) → "Tùy chọn triển khai mới" (New deployment):
 *    - Loại (Type): Ứng dụng web (Web app)
 *    - Thực thi dưới dạng (Execute as): Tôi (Me)
 *    - Người có quyền truy cập (Who has access): Bất kỳ ai (Anyone)
 * 4. Cấp quyền 1 lần cho chính tài khoản của bạn → Copy đường dẫn Web App (/exec).
 * 5. Dán đường dẫn đó vào ô "Link Apps Script" trong tab Bảng điểm của Web App
 *    (hoặc dán vào hằng số DEFAULT_APPS_SCRIPT_URL trong index.html trước khi đẩy GitHub Pages
 *    để cả trung tâm dùng luôn không cần nhập lại).
 * ============================================================================
 */

const SCORE_SPREADSHEET_ID = '1HDSlLOR_62Dc-072F6XtO-NXPyhS45GhIGQYyLqW_yg';

function doGet(e) {
  return ContentService
    .createTextOutput(JSON.stringify({
      ok: true,
      service: 'Lich lam viec - Ghi Bang Diem',
      spreadsheetId: SCORE_SPREADSHEET_ID,
      timestamp: new Date().toISOString()
    }))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(25000);
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const payload = JSON.parse(raw);

    const group = String(payload.group || 'IHOS').toUpperCase(); // 'IHOS' | 'TW'
    const monthStr = String(payload.month || '');                // '2026-12'
    const staffName = String(payload.staffName || '').trim();
    if (!staffName || !monthStr.includes('-')) {
      return jsonOut({ ok: false, error: 'Thiếu tên cán bộ hoặc tháng chấm điểm.' });
    }

    const monthNum = parseInt(monthStr.split('-')[1], 10);
    const ss = SpreadsheetApp.openById(SCORE_SPREADSHEET_ID);
    const sheet = getOrCreateMonthSheet(ss, group, monthNum);

    // 1. Tìm cột cán bộ ở Hàng 2 (từ cột C trở đi)
    const lastCol = Math.max(sheet.getLastColumn(), 18);
    const headerRow = sheet.getRange(2, 1, 1, lastCol).getValues()[0];
    const targetNorm = normalizeVN(staffName).replace(/^nguyet\b/, 'nguyen');
    let empCol = -1;
    let lastEmpCol = 3;

    for (let c = 2; c < headerRow.length; c++) {
      const h = String(headerRow[c] || '').trim();
      if (!h || /^(ghi chu|chu thich|note)/i.test(normalizeVN(h))) continue;
      lastEmpCol = c + 1;
      const hNorm = normalizeVN(h).replace(/^nguyet\b/, 'nguyen');
      if (hNorm === targetNorm) {
        empCol = c + 1; // 1-indexed
      }
    }

    if (empCol === -1) {
      return jsonOut({
        ok: false,
        error: 'Không tìm thấy cột cán bộ "' + staffName + '" trên sheet "' + sheet.getName() + '".'
      });
    }

    const noteCol = lastEmpCol + 1; // Cột ghi chú / link minh chứng ngay sau cột cán bộ cuối
    let updatedRows = 0;
    let insertedRows = 0;

    // Helper tìm lại ranh giới các Mục 1..11 (vì khi chèn dòng vị trí sẽ dịch chuyển)
    function findCategoryBounds() {
      const maxR = Math.min(Math.max(sheet.getLastRow() + 5, 160), 300);
      const colA = sheet.getRange(1, 1, maxR, 1).getValues();
      const anchors = [];
      for (let r = 3; r < colA.length; r++) {
        const val = String(colA[r][0] || '').trim();
        if (/^\d+$/.test(val)) {
          anchors.push({ cat: parseInt(val, 10), row: r + 1 });
        }
      }
      const bounds = {};
      for (let i = 0; i < anchors.length; i++) {
        const cur = anchors[i];
        const nextRow = (i + 1 < anchors.length) ? anchors[i + 1].row : Math.min(cur.row + 30, maxR);
        bounds[cur.cat] = { start: cur.row + 1, end: nextRow - 1 };
      }
      return bounds;
    }

    // 2. Ghi các dòng chi tiết cho Mục 1, 2, 3, 4, 5, 6, 9, 10, 11
    const entries = Array.isArray(payload.entries) ? payload.entries : [];
    for (let i = 0; i < entries.length; i++) {
      const item = entries[i];
      const cat = parseInt(item.cat, 10);
      const title = String(item.title || '').trim();
      const pts = Number(item.points || 0);
      const link = String(item.link || '').trim();
      const note = String(item.note || '').trim();
      if (!cat || cat === 7 || cat === 8 || !title || pts <= 0) continue;

      const bounds = findCategoryBounds();
      const b = bounds[cat];
      if (!b || b.start > b.end) continue;

      const numRows = b.end - b.start + 1;
      const colB = sheet.getRange(b.start, 2, numRows, 1).getValues();
      const titleNorm = normalizeVN(title);

      let matchedRow = -1;
      let firstEmptyRow = -1;

      for (let idx = 0; idx < colB.length; idx++) {
        const cellTitle = String(colB[idx][0] || '').trim();
        const rNum = b.start + idx;
        if (!cellTitle) {
          if (firstEmptyRow === -1) firstEmptyRow = rNum;
        } else if (normalizeVN(cellTitle) === titleNorm) {
          matchedRow = rNum;
          break;
        }
      }

      let targetRow = matchedRow;
      if (targetRow === -1) {
        if (firstEmptyRow !== -1) {
          targetRow = firstEmptyRow;
        } else {
          // Chèn thêm 1 dòng ngay cuối mục đó để không đè mục tiếp theo
          sheet.insertRowAfter(b.end);
          targetRow = b.end + 1;
        }
        sheet.getRange(targetRow, 2).setValue(title);
        insertedRows++;
      } else {
        updatedRows++;
      }

      sheet.getRange(targetRow, empCol).setValue(pts);

      // Ghi link minh chứng / ghi chú nếu có
      const proofText = [link, note].filter(Boolean).join(' | ');
      if (proofText) {
        const existingNote = String(sheet.getRange(targetRow, noteCol).getValue() || '').trim();
        if (!existingNote) {
          sheet.getRange(targetRow, noteCol).setValue(proofText);
        } else if (!existingNote.includes(proofText)) {
          sheet.getRange(targetRow, noteCol).setValue(existingNote + ' ; ' + proofText);
        }
      }
    }

    // 3. Cập nhật Mục 7 (CSKH Zalo/Chat hàng ngày) & Mục 8 (Trực địa bàn)
    const finalBounds = findCategoryBounds();
    if (payload.cskhPoints !== undefined && finalBounds[7]) {
      const r7 = findOrCreateStaffRowInCat(sheet, finalBounds[7], staffName, payload.staffCode || '');
      if (r7 > 0) {
        sheet.getRange(r7, empCol).setValue(Number(payload.cskhPoints || 0));
        if (payload.cskhNote) {
          sheet.getRange(r7, noteCol).setValue(String(payload.cskhNote));
        }
        updatedRows++;
      }
    }

    if (payload.trucPoints !== undefined && Number(payload.trucPoints) > 0 && finalBounds[8]) {
      const r8 = findOrCreateStaffRowInCat(sheet, finalBounds[8], staffName, payload.staffCode || '');
      if (r8 > 0) {
        sheet.getRange(r8, empCol).setValue(Number(payload.trucPoints || 0));
        updatedRows++;
      }
    }

    SpreadsheetApp.flush();
    const newTotal = sheet.getRange(3, empCol).getValue();

    return jsonOut({
      ok: true,
      sheetName: sheet.getName(),
      staffName: staffName,
      colLetter: columnToLetter(empCol),
      updatedRows: updatedRows,
      insertedRows: insertedRows,
      sheetTotal: newTotal
    });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

function getOrCreateMonthSheet(ss, group, monthNum) {
  const allSheets = ss.getSheets();
  const reExact = new RegExp('^\\s*' + group + '_T' + monthNum + '\\s*$', 'i');
  for (let i = 0; i < allSheets.length; i++) {
    if (reExact.test(allSheets[i].getName())) return allSheets[i];
  }

  // Nếu chưa có sheet tháng mới → tìm sheet tháng gần nhất của nhóm đó để nhân bản
  const reAny = new RegExp('^\\s*' + group + '_T(\\d+)\\s*$', 'i');
  let latestSheet = null;
  let latestNum = -1;
  for (let i = 0; i < allSheets.length; i++) {
    const m = allSheets[i].getName().match(reAny);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > latestNum) {
        latestNum = n;
        latestSheet = allSheets[i];
      }
    }
  }
  if (!latestSheet) {
    throw new Error('Không tìm thấy sheet mẫu nào cho nhóm ' + group);
  }

  const newSheet = latestSheet.copyTo(ss);
  newSheet.setName(group + '_T' + monthNum);

  // Xóa trắng điểm cũ ở các dòng công việc (từ dòng 4 đến 250), giữ nguyên tiêu đề mục & công thức dòng 3
  const maxR = Math.min(newSheet.getLastRow(), 250);
  const maxC = Math.max(newSheet.getLastColumn(), 18);
  const colA = newSheet.getRange(4, 1, maxR - 3, 1).getValues();
  for (let i = 0; i < colA.length; i++) {
    const isCatHeader = /^\d+$/.test(String(colA[i][0] || '').trim());
    if (!isCatHeader) {
      newSheet.getRange(i + 4, 3, 1, maxC - 2).clearContent();
    }
  }
  return newSheet;
}

function findOrCreateStaffRowInCat(sheet, bound, staffName, staffCode) {
  const numRows = bound.end - bound.start + 1;
  if (numRows <= 0) return -1;
  const colB = sheet.getRange(bound.start, 2, numRows, 1).getValues();
  const nameNorm = normalizeVN(staffName).replace(/^nguyet\b/, 'nguyen');
  const codeNorm = normalizeVN(staffCode);
  let firstEmpty = -1;

  for (let i = 0; i < colB.length; i++) {
    const raw = String(colB[i][0] || '').trim();
    const rNum = bound.start + i;
    if (!raw) {
      if (firstEmpty === -1) firstEmpty = rNum;
      continue;
    }
    const rawNorm = normalizeVN(raw).replace(/^nguyet\b/, 'nguyen');
    if (rawNorm.includes(nameNorm) || (codeNorm && rawNorm.includes(codeNorm))) {
      return rNum;
    }
  }
  if (firstEmpty !== -1) {
    sheet.getRange(firstEmpty, 2).setValue(staffName);
    return firstEmpty;
  }
  sheet.insertRowAfter(bound.end);
  sheet.getRange(bound.end + 1, 2).setValue(staffName);
  return bound.end + 1;
}

function normalizeVN(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .trim();
}

function columnToLetter(col) {
  let temp = '', letter = '';
  while (col > 0) {
    temp = (col - 1) % 26;
    letter = String.fromCharCode(temp + 65) + letter;
    col = (col - temp - 1) / 26;
  }
  return letter;
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
