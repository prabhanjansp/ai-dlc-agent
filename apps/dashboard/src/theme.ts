import { createTheme } from '@mui/material/styles';

export const dashboardTheme = createTheme({
  palette: {
    mode: 'dark',
    primary: {
      main: '#60a5fa'
    },
    secondary: {
      main: '#a78bfa'
    },
    background: {
      default: '#0b1120',
      paper: '#111827'
    },
    success: {
      main: '#34d399'
    },
    warning: {
      main: '#fbbf24'
    },
    error: {
      main: '#f87171'
    }
  },
  shape: {
    borderRadius: 10
  },
  typography: {
    fontFamily:
      'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
  }
});
