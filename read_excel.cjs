const XLSX = require('xlsx');
const wb = XLSX.readFile('LP_VC_DD_master.xlsx');
console.log('Sheets:', wb.SheetNames);

// Read 전제 sheet
const ws = wb.Sheets['전제'] || wb.Sheets[wb.SheetNames[0]];
const data = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
data.forEach((row, i) => {
  if (row.some(c => c !== '')) {
    console.log(`R${i+1}: ${row.map(c => String(c).trim()).join(' | ')}`);
  }
});
