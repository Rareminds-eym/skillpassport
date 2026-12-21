import RawReactApexChart from 'react-apexcharts';

/**
 * Shared ReactApexChart wrapper that unwraps CommonJS `.default` interop
 * in Vite/Rolldown builds.
 */
const ReactApexChart = (typeof RawReactApexChart === 'function'
  ? RawReactApexChart
  : (RawReactApexChart as { default?: typeof RawReactApexChart })?.default ||
    RawReactApexChart) as typeof RawReactApexChart;

export default ReactApexChart;
