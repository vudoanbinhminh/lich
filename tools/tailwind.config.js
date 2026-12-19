module.exports = {
  content: ['./index.html'],
  theme: { extend: {
    fontFamily: { sans: ['"Plus Jakarta Sans"', 'system-ui', '-apple-system', 'sans-serif'] },
    colors: { canvas: '#ECEEF6', shell: '#F7F8FC', ink: '#151726', panel: '#161829', panelCard: '#202338',
              brand: '#5B4BFF', brandLight: '#6F63FF', brandSoft: '#EEF0FF' },
    boxShadow: { shell: '0 20px 60px -20px rgba(21, 23, 38, 0.12)', card: '0 4px 20px -4px rgba(21, 23, 38, 0.05)',
                 glow: '0 10px 28px -6px rgba(91, 75, 255, 0.45)' }
  } }
};
