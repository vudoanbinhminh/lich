/**
 * ============================================================================
 * GOOGLE APPS SCRIPT — TỰ ĐỘNG GHI BẢNG ĐIỂM CUỐI THÁNG (IHOS & TW)
 * Kết nối trực tiếp từ Web App "Lịch làm việc — By Bình Minh"
 * File đích: 2026 TW, IHOS DANH GIA NHAN VIEN ONB
 * Phiên bản v2: Batch RPC (nhanh hơn 5–7x), chống Formula Injection, cộng dồn
 * buổi trùng tên khác ngày, giữ công thức khi nhân bản tháng mới & _AUDIT_LOG.
 * ============================================================================
 */

const SCORE_SPREADSHEET_ID = '1HDSlLOR_62Dc-072F6XtO-NXPyhS45GhIGQYyLqW_yg';
// Sheet RIÊNG TƯ chứa tài khoản Zoom (tab đầu tiên, dòng 1 là tiêu đề):
// STT | Email | Phòng ban | Người phụ trách | Mật khẩu | Nhóm | Meeting ID | Passcode | Trạng thái
const ZOOM_SPREADSHEET_ID = '1c8eW_HqSeET0ZxWUvrEcHobV3Yo21NNJVCh7KbmVsa0';
// Mã truy cập đặt trong: Project Settings > Script Properties > thêm ACCESS_CODE (KHÔNG ghi trong code).
const ALLOWED_GROUPS = { IHOS: true, TW: true };
const MAX_ENTRIES_PER_REQUEST = 100;
const MAX_POINTS_PER_ENTRY = 50;
const MAX_JIRA_MONTH_CAP = 5;

function doGet(e) {
  return jsonOut({
    ok: true,
    service: 'Lich lam viec - Ghi Bang Diem v2',
    timestamp: new Date().toISOString()
  });
}

function doPost(e) {
  let payload;
  try {
    payload = JSON.parse((e && e.postData && e.postData.contents) ? e.postData.contents : '{}');
  } catch (err) {
    return jsonOut({ ok: false, error: 'Dữ liệu gửi lên không hợp lệ.' });
  }
  const auth = checkAccessCode_(payload && payload.code);
  if (!auth.ok) return jsonOut(auth);
  if (payload.action === 'zoom') return jsonOut(readZoomAccounts_());
  return scorePost_(e);
}

function checkAccessCode_(code) {
  const real = PropertiesService.getScriptProperties().getProperty('ACCESS_CODE');
  if (!real) return { ok: false, error: 'Chưa đặt ACCESS_CODE trong Script Properties.' };
  const given = String(code || '');
  let diff = given.length ^ real.length;           // so sánh không dừng sớm
  for (let i = 0; i < real.length; i++) diff |= (given.charCodeAt(i) || 0) ^ real.charCodeAt(i);
  if (diff !== 0) {
    Utilities.sleep(1500);                         // làm chậm dò mã
    return { ok: false, needCode: true, error: 'Sai mã truy cập.' };
  }
  return { ok: true };
}

function readZoomAccounts_() {
  const sheet = SpreadsheetApp.openById(ZOOM_SPREADSHEET_ID).getSheets()[0];
  const rows = sheet.getDataRange().getDisplayValues();
  const accounts = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const email = String(row[1] || '').trim();
    if (!email || email.indexOf('@') < 0) continue;
    accounts.push({
      email: email,
      dept: String(row[2] || '').trim(),
      owner: String(row[3] || '').trim(),
      password: String(row[4] || '').trim(),
      group: String(row[5] || '').trim(),
      meetingId: String(row[6] || '').trim(),
      passcode: String(row[7] || '').trim(),
      status: String(row[8] || 'Hoạt động').trim()
    });
  }
  return { ok: true, accounts: accounts };
}

function scorePost_(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(25000);
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const payload = JSON.parse(raw);

    // 1. Kiểm tra đầu vào chặt (chống Regex Injection & dữ liệu lỗi)
    const group = String(payload.group || 'IHOS').trim().toUpperCase();
    if (!ALLOWED_GROUPS[group]) {
      return jsonOut({ ok: false, error: 'Nhóm không hợp lệ (chỉ hỗ trợ IHOS hoặc TW).' });
    }

    const monthStr = String(payload.month || '').trim();
    const staffName = String(payload.staffName || '').trim();
    if (!staffName || staffName.length > 80 || !/^\d{4}-\d{1,2}$/.test(monthStr)) {
      return jsonOut({ ok: false, error: 'Thiếu hoặc sai định dạng tên cán bộ / tháng chấm điểm.' });
    }

    const monthNum = parseInt(monthStr.split('-')[1], 10);
    if (!Number.isInteger(monthNum) || monthNum < 1 || monthNum > 12) {
      return jsonOut({ ok: false, error: 'Tháng chấm điểm không hợp lệ (1..12).' });
    }

    // 2. Giới hạn tần suất cơ bản (tối đa 15 lượt ghi / phút / cán bộ)
    const cache = CacheService.getScriptCache();
    const rateKey = 'rl_' + normalizeVN(staffName).replace(/\s+/g, '_').slice(0, 40);
    const hitCount = parseInt(cache.get(rateKey) || '0', 10);
    if (hitCount >= 15) {
      return jsonOut({ ok: false, error: 'Gửi quá nhanh, vui lòng thử lại sau 1 phút.' });
    }
    cache.put(rateKey, String(hitCount + 1), 60);

    const ss = SpreadsheetApp.openById(SCORE_SPREADSHEET_ID);
    const sheet = getOrCreateMonthSheet(ss, group, monthNum);

    // 3. Tìm cột cán bộ ở Hàng 2 (từ cột C trở đi)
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

    const noteCol = lastEmpCol + 1;
    let updatedRows = 0;
    let insertedRows = 0;

    // 4. Đọc toàn bộ cột A, B, empCol, noteCol ĐÚNG 1 LẦN (giảm N+1 RPC từ ~80 xuống ~6)
    const initialLastRow = Math.max(sheet.getLastRow() + 5, 160);
    const colAB = sheet.getRange(1, 1, initialLastRow, 2).getValues();
    const colEmpVals = sheet.getRange(1, empCol, initialLastRow, 1).getValues();
    const colNoteVals = sheet.getRange(1, noteCol, initialLastRow, 1).getValues();

    const anchors = [];
    for (let r = 3; r < colAB.length; r++) {
      const val = String(colAB[r][0] || '').trim();
      if (/^\d+$/.test(val)) {
        anchors.push({ cat: parseInt(val, 10), row: r + 1 });
      }
    }
    const bounds = {};
    for (let i = 0; i < anchors.length; i++) {
      const cur = anchors[i];
      const nextRow = (i + 1 < anchors.length) ? anchors[i + 1].row : Math.max(cur.row + 25, initialLastRow);
      bounds[cur.cat] = { start: cur.row + 1, end: nextRow - 1 };
    }

    // Helper cập nhật cấu trúc bộ nhớ khi chèn thêm dòng mới
    function insertRowInMemory(afterRow) {
      sheet.insertRowAfter(afterRow);
      colAB.splice(afterRow, 0, ['', '']);
      colEmpVals.splice(afterRow, 0, ['']);
      colNoteVals.splice(afterRow, 0, ['']);
      Object.keys(bounds).forEach(function (k) {
        const b = bounds[k];
        if (b.start > afterRow) b.start += 1;
        if (b.end >= afterRow) b.end += 1;
      });
    }

    // 5. Gom nhóm & cộng dồn các entry cùng (cat + titleNorm) để không ghi đè mất điểm buổi khác ngày
    const rawEntries = Array.isArray(payload.entries) ? payload.entries.slice(0, MAX_ENTRIES_PER_REQUEST) : [];
    const groupedEntries = [];
    const entryMap = {};
    for (let i = 0; i < rawEntries.length; i++) {
      const item = rawEntries[i] || {};
      const cat = parseInt(item.cat, 10);
      const title = String(item.title || '').trim().slice(0, 200);
      const pts = Math.round(Number(item.points || 0) * 100) / 100;
      const link = String(item.link || '').trim().slice(0, 300);
      const note = String(item.note || '').trim().slice(0, 200);
      if (!cat || cat < 1 || cat > 11 || cat === 7 || cat === 8 || !title) continue;
      if (!Number.isFinite(pts) || pts <= 0 || pts > MAX_POINTS_PER_ENTRY) continue;

      const key = cat + '::' + normalizeVN(title);
      if (!entryMap[key]) {
        entryMap[key] = { cat: cat, title: title, points: 0, proofs: [] };
        groupedEntries.push(entryMap[key]);
      }
      entryMap[key].points = Math.round((entryMap[key].points + pts) * 100) / 100;
      const pTxt = [link, note].filter(Boolean).join(' | ');
      if (pTxt && entryMap[key].proofs.indexOf(pTxt) === -1) {
        entryMap[key].proofs.push(pTxt);
      }
    }

    // 6. Ghi các dòng chi tiết (kiểm soát trần 5đ cho Mục 11 Jira trên toàn cột)
    let existingJiraSum = 0;
    if (bounds[11]) {
      for (let r = bounds[11].start; r <= bounds[11].end; r++) {
        const v = Number(colEmpVals[r - 1] && colEmpVals[r - 1][0] || 0);
        if (Number.isFinite(v) && v > 0) existingJiraSum += v;
      }
    }

    const dirtyRows = {}; // row1Indexed -> { title?, pts?, note? }
    for (let i = 0; i < groupedEntries.length; i++) {
      const item = groupedEntries[i];
      const b = bounds[item.cat];
      if (!b || b.start > b.end) continue;

      const titleNorm = normalizeVN(item.title);
      let matchedRow = -1;
      let firstEmptyRow = -1;

      for (let rNum = b.start; rNum <= b.end; rNum++) {
        const cellTitle = String((colAB[rNum - 1] && colAB[rNum - 1][1]) || '').trim();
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
          const insertAt = b.end;
          insertRowInMemory(insertAt);
          targetRow = insertAt + 1;
        }
        colAB[targetRow - 1][1] = safeSheetVal(item.title);
        dirtyRows[targetRow] = dirtyRows[targetRow] || {};
        dirtyRows[targetRow].title = safeSheetVal(item.title);
        insertedRows++;
      } else {
        updatedRows++;
      }

      let finalPts = Math.min(item.points, MAX_POINTS_PER_ENTRY);
      if (item.cat === 11) {
        const prevCellPts = Number((colEmpVals[targetRow - 1] && colEmpVals[targetRow - 1][0]) || 0);
        const otherJiraSum = Math.max(0, existingJiraSum - (Number.isFinite(prevCellPts) ? prevCellPts : 0));
        finalPts = Math.round(Math.max(0, Math.min(finalPts, MAX_JIRA_MONTH_CAP - otherJiraSum)) * 100) / 100;
        existingJiraSum = otherJiraSum + finalPts;
      }

      colEmpVals[targetRow - 1][0] = finalPts;
      dirtyRows[targetRow] = dirtyRows[targetRow] || {};
      dirtyRows[targetRow].pts = finalPts;

      const proofText = item.proofs.join(' ; ');
      if (proofText) {
        const existingNote = String((colNoteVals[targetRow - 1] && colNoteVals[targetRow - 1][0]) || '').trim();
        const nextNote = !existingNote
          ? proofText
          : (existingNote.indexOf(proofText) !== -1 ? existingNote : existingNote + ' ; ' + proofText);
        colNoteVals[targetRow - 1][0] = safeSheetVal(nextNote);
        dirtyRows[targetRow].note = safeSheetVal(nextNote);
      }
    }

    // 7. Mục 7 (CSKH) & Mục 8 (Trực địa bàn)
    function findOrCreateStaffRowInMem(catNum) {
      const bound = bounds[catNum];
      if (!bound || bound.start > bound.end) return -1;
      const nameNorm = normalizeVN(staffName).replace(/^nguyet\b/, 'nguyen');
      const codeNorm = normalizeVN(payload.staffCode || '');
      let firstEmpty = -1;

      for (let rNum = bound.start; rNum <= bound.end; rNum++) {
        const rawB = String((colAB[rNum - 1] && colAB[rNum - 1][1]) || '').trim();
        if (!rawB) {
          if (firstEmpty === -1) firstEmpty = rNum;
          continue;
        }
        const rawNorm = normalizeVN(rawB).replace(/^nguyet\b/, 'nguyen');
        if (rawNorm.indexOf(nameNorm) !== -1 || (codeNorm && rawNorm.indexOf(codeNorm) !== -1)) {
          return rNum;
        }
      }
      let target = firstEmpty;
      if (target === -1) {
        const insertAt = bound.end;
        insertRowInMemory(insertAt);
        target = insertAt + 1;
      }
      colAB[target - 1][1] = safeSheetVal(staffName);
      dirtyRows[target] = dirtyRows[target] || {};
      dirtyRows[target].title = safeSheetVal(staffName);
      return target;
    }

    if (payload.cskhPoints !== undefined && bounds[7]) {
      const cskhPts = Math.round(Math.max(0, Math.min(Number(payload.cskhPoints || 0), 200)) * 100) / 100;
      const r7 = findOrCreateStaffRowInMem(7);
      if (r7 > 0) {
        colEmpVals[r7 - 1][0] = cskhPts;
        dirtyRows[r7] = dirtyRows[r7] || {};
        dirtyRows[r7].pts = cskhPts;
        if (payload.cskhNote) {
          const safeN = safeSheetVal(String(payload.cskhNote).slice(0, 250));
          colNoteVals[r7 - 1][0] = safeN;
          dirtyRows[r7].note = safeN;
        }
        updatedRows++;
      }
    }

    if (payload.trucPoints !== undefined && Number(payload.trucPoints) > 0 && bounds[8]) {
      const trucPts = Math.round(Math.max(0, Math.min(Number(payload.trucPoints || 0), 150)) * 100) / 100;
      const r8 = findOrCreateStaffRowInMem(8);
      if (r8 > 0) {
        colEmpVals[r8 - 1][0] = trucPts;
        dirtyRows[r8] = dirtyRows[r8] || {};
        dirtyRows[r8].pts = trucPts;
        updatedRows++;
      }
    }

    // 8. Ghi gom (Batch Write) theo dải dòng thay vì gọi setValue lẻ từng ô
    const dirtyRowNums = Object.keys(dirtyRows).map(Number).filter(function (n) { return n >= 4; });
    if (dirtyRowNums.length > 0) {
      const minR = Math.min.apply(null, dirtyRowNums);
      const maxR = Math.max.apply(null, dirtyRowNums);
      const span = maxR - minR + 1;

      // Chỉ ghi cột B những ô có tiêu đề mới
      const hasNewTitles = dirtyRowNums.some(function (r) { return dirtyRows[r].title !== undefined; });
      if (hasNewTitles) {
        const bSlice = colAB.slice(minR - 1, maxR).map(function (row) { return [row[1]]; });
        sheet.getRange(minR, 2, span, 1).setValues(bSlice);
      }

      // Ghi gom cột điểm của cán bộ
      const empSlice = colEmpVals.slice(minR - 1, maxR);
      sheet.getRange(minR, empCol, span, 1).setValues(empSlice);

      // Ghi gom cột ghi chú nếu có thay đổi
      const hasNotes = dirtyRowNums.some(function (r) { return dirtyRows[r].note !== undefined; });
      if (hasNotes) {
        const noteSlice = colNoteVals.slice(minR - 1, maxR);
        sheet.getRange(minR, noteCol, span, 1).setValues(noteSlice);
      }
    }

    SpreadsheetApp.flush();
    const newTotal = sheet.getRange(3, empCol).getValue();

    // 9. Ghi nhật ký truy vết vào tab _AUDIT_LOG
    appendAuditLog(ss, {
      staffName: staffName,
      group: group,
      sheetName: sheet.getName(),
      colLetter: columnToLetter(empCol),
      insertedRows: insertedRows,
      updatedRows: updatedRows,
      sheetTotal: newTotal
    });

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

  // Xóa trắng điểm cũ theo batch RangeList, GIỮ NGUYÊN mọi ô chứa công thức (=...) & tiêu đề mục
  const maxR = Math.max(newSheet.getLastRow(), 4);
  const maxC = Math.max(newSheet.getLastColumn(), 18);
  if (maxR >= 4) {
    const numR = maxR - 3;
    const colA = newSheet.getRange(4, 1, numR, 1).getValues();
    const formulas = newSheet.getRange(4, 3, numR, maxC - 2).getFormulas();
    const values = newSheet.getRange(4, 3, numR, maxC - 2).getValues();
    const cleared = [];
    for (let i = 0; i < numR; i++) {
      const isCatHeader = /^\d+$/.test(String(colA[i][0] || '').trim());
      const outRow = [];
      for (let j = 0; j < maxC - 2; j++) {
        if (isCatHeader || (formulas[i][j] && formulas[i][j].charAt(0) === '=')) {
          outRow.push(formulas[i][j] || values[i][j]);
        } else {
          outRow.push('');
        }
      }
      cleared.push(outRow);
    }
    newSheet.getRange(4, 3, numR, maxC - 2).setValues(cleared);
  }
  return newSheet;
}

function appendAuditLog(ss, info) {
  try {
    let logSheet = ss.getSheetByName('_AUDIT_LOG');
    if (!logSheet) {
      logSheet = ss.insertSheet('_AUDIT_LOG');
      logSheet.appendRow(['Thời gian', 'Cán bộ', 'Nhóm', 'Sheet', 'Cột', 'Dòng thêm', 'Dòng sửa', 'Tổng điểm mới']);
    }
    logSheet.appendRow([
      new Date().toISOString(),
      safeSheetVal(info.staffName),
      info.group,
      info.sheetName,
      info.colLetter,
      info.insertedRows,
      info.updatedRows,
      info.sheetTotal
    ]);
  } catch (_) {}
}

function safeSheetVal(val) {
  const s = String(val === undefined || val === null ? '' : val);
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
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
