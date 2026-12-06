import { memo } from "react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { CHART_REGISTRY, CHART_CATEGORIES } from "@/components/studio/chart-registry";

// Inline SVG mini-icons per chart key — PowerBI-style pictograms
function ChartIcon({ iconName, disabled }: { iconName: string; disabled?: boolean }) {
  const color = disabled ? "hsl(var(--muted-foreground) / 0.5)" : "hsl(var(--muted-foreground))";
  const accent = disabled ? "hsl(var(--muted-foreground) / 0.4)" : "hsl(var(--primary))";

  const icons: Record<string, React.ReactNode> = {
    "column": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="10" width="5" height="10" rx="1" fill={accent}/>
        <rect x="9" y="5" width="5" height="15" rx="1" fill={accent} fillOpacity="0.75"/>
        <rect x="16" y="13" width="5" height="7" rx="1" fill={accent} fillOpacity="0.5"/>
        <rect x="23" y="8" width="5" height="12" rx="1" fill={accent} fillOpacity="0.65"/>
      </svg>
    ),
    "count-plot": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="3" y="4" width="6" height="16" rx="1" fill={accent}/>
        <rect x="11" y="9" width="6" height="11" rx="1" fill={accent} fillOpacity="0.7"/>
        <rect x="19" y="14" width="6" height="6" rx="1" fill={accent} fillOpacity="0.45"/>
        <line x1="2" y1="21" x2="26" y2="21" stroke={color} strokeWidth="1"/>
      </svg>
    ),
    "bar": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="2" width="14" height="4" rx="1" fill={accent}/>
        <rect x="2" y="8" width="20" height="4" rx="1" fill={accent} fillOpacity="0.75"/>
        <rect x="2" y="14" width="9" height="4" rx="1" fill={accent} fillOpacity="0.5"/>
      </svg>
    ),
    "line": (
      <svg viewBox="0 0 28 22" fill="none">
        <polyline points="2,18 8,10 14,13 20,5 26,8" stroke={accent} strokeWidth="2" strokeLinejoin="round" fill="none"/>
        <circle cx="2" cy="18" r="2" fill={accent}/>
        <circle cx="8" cy="10" r="2" fill={accent}/>
        <circle cx="14" cy="13" r="2" fill={accent}/>
        <circle cx="20" cy="5" r="2" fill={accent}/>
        <circle cx="26" cy="8" r="2" fill={accent}/>
      </svg>
    ),
    "clustered-column": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="8" width="4" height="12" rx="1" fill={accent}/>
        <rect x="7" y="12" width="4" height="8" rx="1" fill={accent} fillOpacity="0.55"/>
        <rect x="14" y="4" width="4" height="16" rx="1" fill={accent}/>
        <rect x="19" y="9" width="4" height="11" rx="1" fill={accent} fillOpacity="0.55"/>
      </svg>
    ),
    "clustered-bar": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="2" width="12" height="3.5" rx="1" fill={accent}/>
        <rect x="2" y="6.5" width="8" height="3.5" rx="1" fill={accent} fillOpacity="0.55"/>
        <rect x="2" y="11" width="18" height="3.5" rx="1" fill={accent}/>
        <rect x="2" y="15.5" width="11" height="3.5" rx="1" fill={accent} fillOpacity="0.55"/>
      </svg>
    ),
    "dual-line": (
      <svg viewBox="0 0 28 22" fill="none">
        <polyline points="2,16 10,8 18,11 26,4" stroke={accent} strokeWidth="2" fill="none"/>
        <polyline points="2,20 10,15 18,17 26,12" stroke={color} strokeWidth="1.5" strokeDasharray="3,2" fill="none"/>
      </svg>
    ),
    "combo": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="10" width="5" height="10" rx="1" fill={accent} fillOpacity="0.6"/>
        <rect x="10" y="6" width="5" height="14" rx="1" fill={accent} fillOpacity="0.6"/>
        <rect x="18" y="13" width="5" height="7" rx="1" fill={accent} fillOpacity="0.6"/>
        <polyline points="4,9 13,5 21,8 26,3" stroke={accent} strokeWidth="2" fill="none"/>
      </svg>
    ),
    "bullet": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="4" width="24" height="6" rx="1" fill={color} fillOpacity="0.3"/>
        <rect x="2" y="4" width="16" height="6" rx="1" fill={color} fillOpacity="0.5"/>
        <rect x="2" y="5.5" width="10" height="3" rx="1" fill={accent}/>
        <line x1="18" y1="3" x2="18" y2="11" stroke={color} strokeWidth="2"/>
        <rect x="2" y="14" width="24" height="6" rx="1" fill={color} fillOpacity="0.3"/>
        <rect x="2" y="15.5" width="14" height="3" rx="1" fill={accent}/>
        <line x1="20" y1="13" x2="20" y2="21" stroke={color} strokeWidth="2"/>
      </svg>
    ),
    "scatter": (
      <svg viewBox="0 0 28 22" fill="none">
        <circle cx="6" cy="16" r="2.5" fill={accent} fillOpacity="0.8"/>
        <circle cx="12" cy="10" r="2" fill={accent} fillOpacity="0.7"/>
        <circle cx="18" cy="14" r="3" fill={accent} fillOpacity="0.6"/>
        <circle cx="22" cy="6" r="2" fill={accent} fillOpacity="0.8"/>
        <circle cx="9" cy="5" r="1.5" fill={accent} fillOpacity="0.5"/>
      </svg>
    ),
    "histogram": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="14" width="5" height="6" rx="1" fill={accent} fillOpacity="0.5"/>
        <rect x="8" y="8" width="5" height="12" rx="1" fill={accent}/>
        <rect x="14" y="4" width="5" height="16" rx="1" fill={accent} fillOpacity="0.85"/>
        <rect x="20" y="10" width="5" height="10" rx="1" fill={accent} fillOpacity="0.6"/>
      </svg>
    ),
    "boxplot": (
      <svg viewBox="0 0 28 22" fill="none">
        <line x1="8" y1="4" x2="8" y2="18" stroke={color} strokeWidth="1.5"/>
        <rect x="4" y="7" width="8" height="8" rx="1" stroke={accent} strokeWidth="1.5" fill="none"/>
        <line x1="4" y1="11" x2="12" y2="11" stroke={accent} strokeWidth="1.5"/>
        <line x1="20" y1="6" x2="20" y2="17" stroke={color} strokeWidth="1.5"/>
        <rect x="16" y="9" width="8" height="6" rx="1" stroke={accent} strokeWidth="1.5" fill="none"/>
        <line x1="16" y1="12" x2="24" y2="12" stroke={accent} strokeWidth="1.5"/>
      </svg>
    ),
    "violin": (
      <svg viewBox="0 0 28 22" fill="none">
        <path d="M8,3 C4,7 4,15 8,19 C6,15 6,7 8,3 Z" fill={accent} fillOpacity="0.5"/>
        <path d="M20,3 C13,7 13,15 20,19 C17,15 17,7 20,3 Z" fill={accent} fillOpacity="0.5"/>
        <line x1="8" y1="11" x2="8" y2="11" stroke={color} strokeWidth="2"/>
        <line x1="20" y1="11" x2="20" y2="11" stroke={color} strokeWidth="2"/>
      </svg>
    ),
    "packed-bubble": (
      <svg viewBox="0 0 28 22" fill="none">
        <circle cx="10" cy="12" r="7" fill={accent} fillOpacity="0.5"/>
        <circle cx="20" cy="10" r="5" fill={accent} fillOpacity="0.65"/>
        <circle cx="6" cy="6" r="3" fill={accent} fillOpacity="0.4"/>
      </svg>
    ),
    "donut": (
      <svg viewBox="0 0 28 22" fill="none">
        <circle cx="14" cy="11" r="8" stroke={accent} strokeWidth="5" strokeDasharray="20 11" strokeDashoffset="-2" fill="none"/>
        <circle cx="14" cy="11" r="8" stroke={color} strokeWidth="5" strokeDasharray="11 20" strokeDashoffset="18" fill="none" opacity="0.4"/>
        <circle cx="14" cy="11" r="4" fill="none" stroke={color} strokeWidth="0"/>
      </svg>
    ),
    "stacked-column": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="3" y="14" width="6" height="6" rx="1" fill={accent}/>
        <rect x="3" y="8" width="6" height="6" rx="1" fill={accent} fillOpacity="0.6"/>
        <rect x="3" y="4" width="6" height="4" rx="1" fill={accent} fillOpacity="0.35"/>
        <rect x="12" y="12" width="6" height="8" rx="1" fill={accent}/>
        <rect x="12" y="7" width="6" height="5" rx="1" fill={accent} fillOpacity="0.6"/>
        <rect x="21" y="16" width="6" height="4" rx="1" fill={accent}/>
        <rect x="21" y="10" width="6" height="6" rx="1" fill={accent} fillOpacity="0.6"/>
      </svg>
    ),
    "stacked-bar-100": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="3" width="10" height="5" rx="1" fill={accent}/>
        <rect x="12" y="3" width="8" height="5" rx="1" fill={accent} fillOpacity="0.6"/>
        <rect x="20" y="3" width="6" height="5" rx="1" fill={accent} fillOpacity="0.35"/>
        <rect x="2" y="10" width="14" height="5" rx="1" fill={accent}/>
        <rect x="16" y="10" width="10" height="5" rx="1" fill={accent} fillOpacity="0.6"/>
        <rect x="2" y="17" width="7" height="5" rx="1" fill={accent}/>
        <rect x="9" y="17" width="19" height="5" rx="1" fill={accent} fillOpacity="0.6"/>
      </svg>
    ),
    "stacked-column-100": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="3" y="15" width="6" height="5" rx="1" fill={accent}/>
        <rect x="3" y="9" width="6" height="6" rx="1" fill={accent} fillOpacity="0.6"/>
        <rect x="3" y="2" width="6" height="7" rx="1" fill={accent} fillOpacity="0.35"/>
        <rect x="12" y="13" width="6" height="7" rx="1" fill={accent}/>
        <rect x="12" y="7" width="6" height="6" rx="1" fill={accent} fillOpacity="0.6"/>
        <rect x="12" y="2" width="6" height="5" rx="1" fill={accent} fillOpacity="0.35"/>
        <rect x="21" y="10" width="6" height="10" rx="1" fill={accent}/>
        <rect x="21" y="2" width="6" height="8" rx="1" fill={accent} fillOpacity="0.6"/>
      </svg>
    ),
    "stacked-area": (
      <svg viewBox="0 0 28 22" fill="none">
        <path d="M2,20 L8,14 L14,16 L20,10 L26,12 L26,20 Z" fill={accent} fillOpacity="0.4"/>
        <path d="M2,20 L8,10 L14,12 L20,6 L26,8 L26,20 Z" fill={accent} fillOpacity="0.25"/>
        <polyline points="2,14 8,8 14,10 20,4 26,6" stroke={accent} strokeWidth="1.5" fill="none"/>
      </svg>
    ),
    "treemap": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="2" width="14" height="12" rx="1" fill={accent} fillOpacity="0.7"/>
        <rect x="18" y="2" width="8" height="6" rx="1" fill={accent} fillOpacity="0.5"/>
        <rect x="18" y="10" width="8" height="4" rx="1" fill={accent} fillOpacity="0.35"/>
        <rect x="2" y="16" width="8" height="4" rx="1" fill={accent} fillOpacity="0.45"/>
        <rect x="12" y="16" width="14" height="4" rx="1" fill={accent} fillOpacity="0.3"/>
      </svg>
    ),
    "funnel": (
      <svg viewBox="0 0 28 22" fill="none">
        <path d="M2,3 L26,3 L20,9 L8,9 Z" fill={accent} fillOpacity="0.8"/>
        <path d="M8,10 L20,10 L17,16 L11,16 Z" fill={accent} fillOpacity="0.6"/>
        <path d="M11,17 L17,17 L15,21 L13,21 Z" fill={accent} fillOpacity="0.4"/>
      </svg>
    ),
    "waterfall": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="12" width="4" height="8" rx="1" fill={accent}/>
        <rect x="8" y="8" width="4" height="4" rx="1" fill="hsl(var(--success))" fillOpacity="0.8"/>
        <rect x="14" y="5" width="4" height="3" rx="1" fill="hsl(var(--success))" fillOpacity="0.8"/>
        <rect x="20" y="9" width="4" height="4" rx="1" fill="hsl(var(--destructive))" fillOpacity="0.8"/>
        <line x1="2" y1="20" x2="26" y2="20" stroke={color} strokeWidth="1"/>
      </svg>
    ),
    "heatmap": (
      <svg viewBox="0 0 28 22" fill="none">
        {[0,1,2,3].map(row => [0,1,2,3].map(col => (
          <rect key={`${row}-${col}`} x={2+col*6.5} y={2+row*5} width="5.5" height="4" rx="0.5"
            fill={accent} fillOpacity={0.2 + (row*4+col)*0.05}/>
        )))}
      </svg>
    ),
    "scatter-plot": (
      <svg viewBox="0 0 28 22" fill="none">
        <circle cx="7" cy="15" r="2" fill={accent} fillOpacity="0.8"/>
        <circle cx="13" cy="9" r="2.5" fill={accent} fillOpacity="0.7"/>
        <circle cx="19" cy="13" r="2" fill={accent} fillOpacity="0.6"/>
        <circle cx="23" cy="5" r="1.5" fill={accent} fillOpacity="0.8"/>
        <line x1="3" y1="20" x2="26" y2="4" stroke={color} strokeWidth="1" strokeDasharray="2,2"/>
      </svg>
    ),
    "decomposition-tree": (
      <svg viewBox="0 0 28 22" fill="none">
        <circle cx="5" cy="11" r="2.5" fill={accent}/>
        <line x1="7.5" y1="11" x2="13" y2="6" stroke={color} strokeWidth="1.5"/>
        <line x1="7.5" y1="11" x2="13" y2="16" stroke={color} strokeWidth="1.5"/>
        <circle cx="15" cy="6" r="2" fill={accent} fillOpacity="0.7"/>
        <circle cx="15" cy="16" r="2" fill={accent} fillOpacity="0.7"/>
        <line x1="17" y1="6" x2="22" y2="4" stroke={color} strokeWidth="1.5"/>
        <line x1="17" y1="6" x2="22" y2="9" stroke={color} strokeWidth="1.5"/>
        <line x1="17" y1="16" x2="22" y2="14" stroke={color} strokeWidth="1.5"/>
        <line x1="17" y1="16" x2="22" y2="19" stroke={color} strokeWidth="1.5"/>
        <circle cx="23" cy="4" r="1.5" fill={accent} fillOpacity="0.5"/>
        <circle cx="23" cy="9" r="1.5" fill={accent} fillOpacity="0.5"/>
        <circle cx="23" cy="14" r="1.5" fill={accent} fillOpacity="0.5"/>
        <circle cx="23" cy="19" r="1.5" fill={accent} fillOpacity="0.5"/>
      </svg>
    ),
    "gantt": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="4" width="14" height="3.5" rx="1" fill={accent}/>
        <rect x="8" y="9.5" width="16" height="3.5" rx="1" fill={accent} fillOpacity="0.65"/>
        <rect x="4" y="15" width="10" height="3.5" rx="1" fill={accent} fillOpacity="0.45"/>
      </svg>
    ),
    "ribbon": (
      <svg viewBox="0 0 28 22" fill="none">
        <path d="M4,2 C4,2 12,8 12,11 C12,14 4,20 4,20" stroke={accent} strokeWidth="3" fill="none" strokeLinecap="round"/>
        <path d="M24,2 C24,2 16,8 16,11 C16,14 24,20 24,20" stroke={accent} strokeWidth="3" fill="none" strokeLinecap="round" opacity="0.6"/>
        <path d="M4,8 C8,9 20,9 24,8" stroke={color} strokeWidth="1" fill="none"/>
        <path d="M4,14 C8,13 20,13 24,14" stroke={color} strokeWidth="1" fill="none"/>
      </svg>
    ),
    "symbol-map": (
      <svg viewBox="0 0 28 22" fill="none">
        <ellipse cx="14" cy="14" rx="11" ry="6" stroke={color} strokeWidth="1" fill="none" opacity="0.4"/>
        <circle cx="10" cy="10" r="2.5" fill={accent} fillOpacity="0.8"/>
        <circle cx="18" cy="8" r="1.5" fill={accent} fillOpacity="0.6"/>
        <circle cx="14" cy="15" r="2" fill={accent} fillOpacity="0.5"/>
        <circle cx="7" cy="14" r="1" fill={accent} fillOpacity="0.4"/>
      </svg>
    ),
    "choropleth": (
      <svg viewBox="0 0 28 22" fill="none">
        <path d="M4,4 L14,2 L24,6 L22,18 L14,20 L4,16 Z" fill={accent} fillOpacity="0.3" stroke={color} strokeWidth="0.5"/>
        <path d="M4,4 L14,2 L14,11 L4,10 Z" fill={accent} fillOpacity="0.6"/>
        <path d="M14,2 L24,6 L22,12 L14,11 Z" fill={accent} fillOpacity="0.4"/>
        <path d="M4,10 L14,11 L14,20 L4,16 Z" fill={accent} fillOpacity="0.25"/>
      </svg>
    ),
    "density-map": (
      <svg viewBox="0 0 28 22" fill="none">
        <ellipse cx="12" cy="12" rx="9" ry="7" fill={accent} fillOpacity="0.15"/>
        <ellipse cx="12" cy="12" rx="6" ry="4.5" fill={accent} fillOpacity="0.25"/>
        <ellipse cx="12" cy="12" rx="3" ry="2.5" fill={accent} fillOpacity="0.5"/>
        <circle cx="12" cy="12" r="1.5" fill={accent} fillOpacity="0.9"/>
      </svg>
    ),
    "azure-maps": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="1" y="1" width="26" height="20" rx="2" stroke={color} strokeWidth="0.75" strokeOpacity="0.5"/>
        <line x1="10" y1="1" x2="10" y2="21" stroke={color} strokeWidth="0.5" strokeOpacity="0.35"/>
        <line x1="19" y1="1" x2="19" y2="21" stroke={color} strokeWidth="0.5" strokeOpacity="0.35"/>
        <line x1="1" y1="8" x2="27" y2="8" stroke={color} strokeWidth="0.5" strokeOpacity="0.35"/>
        <line x1="1" y1="15" x2="27" y2="15" stroke={color} strokeWidth="0.5" strokeOpacity="0.35"/>
        <path d="M15,4 C11.5,4 9,6.5 9,9.7 C9,13.5 15,19 15,19 C15,19 21,13.5 21,9.7 C21,6.5 18.5,4 15,4 Z" fill={accent} fillOpacity="0.85"/>
        <circle cx="15" cy="9.5" r="2.2" fill="white" fillOpacity="0.9"/>
      </svg>
    ),
    "card": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="4" width="24" height="14" rx="2" stroke={color} strokeWidth="1" fill="none"/>
        <text x="14" y="15" textAnchor="middle" fontSize="9" fontWeight="bold" fill={accent}>42K</text>
      </svg>
    ),
    "kpi": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="4" width="24" height="14" rx="2" stroke={color} strokeWidth="1" fill="none"/>
        <text x="14" y="12" textAnchor="middle" fontSize="7" fontWeight="bold" fill={accent}>1.2M</text>
        <text x="14" y="18" textAnchor="middle" fontSize="5" fill="hsl(var(--success))">▲ 8.4%</text>
      </svg>
    ),
    "gauge": (
      <svg viewBox="0 0 28 22" fill="none">
        <path d="M4,18 A10,10 0 0,1 24,18" stroke={color} strokeWidth="3" fill="none" strokeLinecap="round" opacity="0.3"/>
        <path d="M4,18 A10,10 0 0,1 18,9" stroke={accent} strokeWidth="3" fill="none" strokeLinecap="round"/>
        <line x1="14" y1="18" x2="18" y2="10" stroke={color} strokeWidth="1.5" strokeLinecap="round"/>
      </svg>
    ),
    "multi-row-card": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="2" width="11" height="8" rx="1.5" stroke={color} strokeWidth="1" fill="none"/>
        <rect x="15" y="2" width="11" height="8" rx="1.5" stroke={color} strokeWidth="1" fill="none"/>
        <rect x="2" y="12" width="11" height="8" rx="1.5" stroke={color} strokeWidth="1" fill="none"/>
        <rect x="15" y="12" width="11" height="8" rx="1.5" stroke={color} strokeWidth="1" fill="none"/>
        <text x="7.5" y="8" textAnchor="middle" fontSize="5" fill={accent}>43K</text>
        <text x="20.5" y="8" textAnchor="middle" fontSize="5" fill={accent}>12%</text>
      </svg>
    ),
    "table": (
      <svg viewBox="0 0 28 22" fill="none">
        <line x1="2" y1="7" x2="26" y2="7" stroke={color} strokeWidth="1"/>
        <line x1="2" y1="12" x2="26" y2="12" stroke={color} strokeWidth="0.5" opacity="0.5"/>
        <line x1="2" y1="17" x2="26" y2="17" stroke={color} strokeWidth="0.5" opacity="0.5"/>
        <line x1="11" y1="2" x2="11" y2="20" stroke={color} strokeWidth="0.5" opacity="0.5"/>
        <line x1="20" y1="2" x2="20" y2="20" stroke={color} strokeWidth="0.5" opacity="0.5"/>
        <rect x="2" y="2" width="24" height="5" rx="0.5" fill={accent} fillOpacity="0.2"/>
      </svg>
    ),
    "matrix": (
      <svg viewBox="0 0 28 22" fill="none">
        {[0,1,2].map(row => [0,1,2].map(col => (
          <rect key={`${row}-${col}`} x={2+col*8.5} y={2+row*6.5} width="7.5" height="5.5" rx="0.5"
            stroke={color} strokeWidth="0.5" fill={accent} fillOpacity={row===0||col===0 ? 0.2 : 0}/>
        )))}
      </svg>
    ),
    "highlight-table": (
      <svg viewBox="0 0 28 22" fill="none">
        {[0,1,2,3].map(row => [0,1,2].map(col => (
          <rect key={`${row}-${col}`} x={2+col*8.5} y={2+row*5} width="7.5" height="4" rx="0.5"
            fill={accent} fillOpacity={0.08 + ((row*3+col) % 4) * 0.18}/>
        )))}
      </svg>
    ),
    "radar": (
      <svg viewBox="0 0 28 22" fill="none">
        <polygon points="14,2 24,9 20,19 8,19 4,9" stroke={color} strokeWidth="1" fill="none"/>
        <polygon points="14,6 20,10 18,16 10,16 8,10" fill={accent} fillOpacity="0.45" stroke={accent} strokeWidth="1.2"/>
        <line x1="14" y1="11" x2="14" y2="2" stroke={color} strokeWidth="0.6"/><line x1="14" y1="11" x2="24" y2="9" stroke={color} strokeWidth="0.6"/><line x1="14" y1="11" x2="20" y2="19" stroke={color} strokeWidth="0.6"/><line x1="14" y1="11" x2="8" y2="19" stroke={color} strokeWidth="0.6"/><line x1="14" y1="11" x2="4" y2="9" stroke={color} strokeWidth="0.6"/>
      </svg>
    ),
    "lollipop": (
      <svg viewBox="0 0 28 22" fill="none">
        <line x1="6" y1="19" x2="6" y2="9" stroke={accent} strokeWidth="1.5"/><circle cx="6" cy="8" r="2.5" fill={accent}/>
        <line x1="14" y1="19" x2="14" y2="4" stroke={accent} strokeWidth="1.5"/><circle cx="14" cy="4" r="2.5" fill={accent}/>
        <line x1="22" y1="19" x2="22" y2="12" stroke={accent} strokeWidth="1.5"/><circle cx="22" cy="11" r="2.5" fill={accent}/>
        <line x1="2" y1="19.5" x2="26" y2="19.5" stroke={color} strokeWidth="1"/>
      </svg>
    ),
    "dumbbell": (
      <svg viewBox="0 0 28 22" fill="none">
        <line x1="6" y1="5" x2="18" y2="5" stroke={color} strokeWidth="2"/><circle cx="6" cy="5" r="2.5" fill={accent}/><circle cx="18" cy="5" r="2.5" fill={accent} fillOpacity="0.55"/>
        <line x1="10" y1="11" x2="24" y2="11" stroke={color} strokeWidth="2"/><circle cx="10" cy="11" r="2.5" fill={accent}/><circle cx="24" cy="11" r="2.5" fill={accent} fillOpacity="0.55"/>
        <line x1="4" y1="17" x2="14" y2="17" stroke={color} strokeWidth="2"/><circle cx="4" cy="17" r="2.5" fill={accent}/><circle cx="14" cy="17" r="2.5" fill={accent} fillOpacity="0.55"/>
      </svg>
    ),
    "slope": (
      <svg viewBox="0 0 28 22" fill="none">
        <line x1="6" y1="2" x2="6" y2="20" stroke={color} strokeWidth="0.8"/><line x1="22" y1="2" x2="22" y2="20" stroke={color} strokeWidth="0.8"/>
        <line x1="6" y1="16" x2="22" y2="5" stroke={accent} strokeWidth="1.6"/><line x1="6" y1="6" x2="22" y2="14" stroke={accent} strokeWidth="1.6" strokeOpacity="0.55"/><line x1="6" y1="11" x2="22" y2="11" stroke={color} strokeWidth="1.2"/>
        <circle cx="6" cy="16" r="1.8" fill={accent}/><circle cx="22" cy="5" r="1.8" fill={accent}/><circle cx="6" cy="6" r="1.8" fill={accent}/><circle cx="22" cy="14" r="1.8" fill={accent}/>
      </svg>
    ),
    "bump": (
      <svg viewBox="0 0 28 22" fill="none">
        <path d="M3,5 C9,5 9,16 14,16 S20,5 25,5" stroke={accent} strokeWidth="2" fill="none"/><path d="M3,16 C9,16 9,5 14,5 S20,16 25,16" stroke={accent} strokeWidth="2" strokeOpacity="0.5" fill="none"/>
        <circle cx="3" cy="5" r="2" fill={accent}/><circle cx="25" cy="5" r="2" fill={accent}/><circle cx="3" cy="16" r="2" fill={accent} fillOpacity="0.5"/><circle cx="25" cy="16" r="2" fill={accent} fillOpacity="0.5"/>
      </svg>
    ),
    "butterfly": (
      <svg viewBox="0 0 28 22" fill="none">
        <line x1="14" y1="2" x2="14" y2="20" stroke={color} strokeWidth="0.8"/>
        <rect x="6" y="3" width="8" height="4" fill={accent}/><rect x="14" y="3" width="6" height="4" fill={accent} fillOpacity="0.5"/>
        <rect x="3" y="9" width="11" height="4" fill={accent}/><rect x="14" y="9" width="9" height="4" fill={accent} fillOpacity="0.5"/>
        <rect x="8" y="15" width="6" height="4" fill={accent}/><rect x="14" y="15" width="4" height="4" fill={accent} fillOpacity="0.5"/>
      </svg>
    ),
    "candlestick": (
      <svg viewBox="0 0 28 22" fill="none">
        <line x1="6" y1="3" x2="6" y2="19" stroke="hsl(var(--success))" strokeWidth="1.2"/><rect x="3.5" y="7" width="5" height="8" fill="hsl(var(--success))" fillOpacity="0.5" stroke="hsl(var(--success))"/>
        <line x1="14" y1="2" x2="14" y2="17" stroke="hsl(var(--destructive))" strokeWidth="1.2"/><rect x="11.5" y="5" width="5" height="9" fill="hsl(var(--destructive))"/>
        <line x1="22" y1="5" x2="22" y2="20" stroke="hsl(var(--success))" strokeWidth="1.2"/><rect x="19.5" y="9" width="5" height="7" fill="hsl(var(--success))" fillOpacity="0.5" stroke="hsl(var(--success))"/>
      </svg>
    ),
    "ohlc": (
      <svg viewBox="0 0 28 22" fill="none">
        <line x1="6" y1="3" x2="6" y2="19" stroke={accent} strokeWidth="1.4"/><line x1="3" y1="14" x2="6" y2="14" stroke={accent} strokeWidth="1.4"/><line x1="6" y1="7" x2="9" y2="7" stroke={accent} strokeWidth="1.4"/>
        <line x1="14" y1="2" x2="14" y2="16" stroke={accent} strokeWidth="1.4"/><line x1="11" y1="5" x2="14" y2="5" stroke={accent} strokeWidth="1.4"/><line x1="14" y1="12" x2="17" y2="12" stroke={accent} strokeWidth="1.4"/>
        <line x1="22" y1="5" x2="22" y2="20" stroke={accent} strokeWidth="1.4"/><line x1="19" y1="17" x2="22" y2="17" stroke={accent} strokeWidth="1.4"/><line x1="22" y1="9" x2="25" y2="9" stroke={accent} strokeWidth="1.4"/>
      </svg>
    ),
    "marimekko": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="2" width="12" height="9" fill={accent}/><rect x="2" y="11" width="12" height="9" fill={accent} fillOpacity="0.5"/>
        <rect x="15" y="2" width="6" height="14" fill={accent} fillOpacity="0.75"/><rect x="15" y="16" width="6" height="4" fill={accent} fillOpacity="0.4"/>
        <rect x="22" y="2" width="4" height="5" fill={accent} fillOpacity="0.6"/><rect x="22" y="7" width="4" height="13" fill={accent} fillOpacity="0.3"/>
      </svg>
    ),
    "sunburst": (
      <svg viewBox="0 0 28 22" fill="none">
        <circle cx="14" cy="11" r="3" fill={accent}/>
        <path d="M14,6 A5,5 0 0 1 19,11 L16.5,11 A2.5,2.5 0 0 0 14,8.5 Z" fill={accent} fillOpacity="0.75"/>
        <circle cx="14" cy="11" r="6.5" stroke={accent} strokeWidth="3" strokeOpacity="0.55" strokeDasharray="12 6 8 4" fill="none"/>
        <circle cx="14" cy="11" r="9.5" stroke={accent} strokeWidth="2.5" strokeOpacity="0.3" strokeDasharray="16 8 10 6" fill="none"/>
      </svg>
    ),
    "calendar-heatmap": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="3" y="3" width="4" height="4" rx="0.8" fill={accent} fillOpacity="0.9"/><rect x="8" y="3" width="4" height="4" rx="0.8" fill={accent} fillOpacity="0.3"/><rect x="13" y="3" width="4" height="4" rx="0.8" fill={accent} fillOpacity="0.6"/><rect x="18" y="3" width="4" height="4" rx="0.8" fill={accent} fillOpacity="0.2"/>
        <rect x="3" y="8.5" width="4" height="4" rx="0.8" fill={accent} fillOpacity="0.4"/><rect x="8" y="8.5" width="4" height="4" rx="0.8" fill={accent} fillOpacity="0.8"/><rect x="13" y="8.5" width="4" height="4" rx="0.8" fill={accent} fillOpacity="0.2"/><rect x="18" y="8.5" width="4" height="4" rx="0.8" fill={accent} fillOpacity="0.7"/>
        <rect x="3" y="14" width="4" height="4" rx="0.8" fill={accent} fillOpacity="0.25"/><rect x="8" y="14" width="4" height="4" rx="0.8" fill={accent} fillOpacity="0.55"/><rect x="13" y="14" width="4" height="4" rx="0.8" fill={accent} fillOpacity="0.95"/><rect x="18" y="14" width="4" height="4" rx="0.8" fill={accent} fillOpacity="0.35"/>
      </svg>
    ),
    "sankey": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="3" width="3" height="16" fill={accent}/><rect x="23" y="3" width="3" height="7" fill={accent} fillOpacity="0.6"/><rect x="23" y="13" width="3" height="6" fill={accent} fillOpacity="0.6"/>
        <path d="M5,6 C14,6 14,6 23,6" stroke={accent} strokeOpacity="0.4" strokeWidth="5" fill="none"/><path d="M5,15 C14,15 14,16 23,16" stroke={accent} strokeOpacity="0.4" strokeWidth="4" fill="none"/>
      </svg>
    ),
    "chord": (
      <svg viewBox="0 0 28 22" fill="none">
        <circle cx="14" cy="11" r="8.5" stroke={color} strokeWidth="1" fill="none"/>
        <path d="M14,2.5 A8.5,8.5 0 0 1 21.4,6.8" stroke={accent} strokeWidth="3" fill="none"/><path d="M21,15.5 A8.5,8.5 0 0 1 14,19.5" stroke={accent} strokeOpacity="0.6" strokeWidth="3" fill="none"/>
        <path d="M17,3.5 Q14,11 20,15.5" stroke={accent} strokeWidth="1.5" fill="none"/><path d="M9,4.5 Q14,11 14,19" stroke={accent} strokeOpacity="0.5" strokeWidth="1.5" fill="none"/>
      </svg>
    ),
    "scatter-matrix": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="2" width="24" height="18" rx="1" stroke={color} strokeWidth="0.8" fill="none"/><line x1="10" y1="2" x2="10" y2="20" stroke={color} strokeWidth="0.6"/><line x1="18" y1="2" x2="18" y2="20" stroke={color} strokeWidth="0.6"/><line x1="2" y1="8" x2="26" y2="8" stroke={color} strokeWidth="0.6"/><line x1="2" y1="14" x2="26" y2="14" stroke={color} strokeWidth="0.6"/>
        <circle cx="5" cy="17" r="0.9" fill={accent}/><circle cx="7" cy="16" r="0.9" fill={accent}/><circle cx="8" cy="18" r="0.9" fill={accent}/><circle cx="5" cy="11" r="0.9" fill={accent}/><circle cx="8" cy="10" r="0.9" fill={accent}/><circle cx="13" cy="17" r="0.9" fill={accent}/><circle cx="15" cy="16" r="0.9" fill={accent}/><circle cx="16" cy="18" r="0.9" fill={accent}/>
      </svg>
    ),
    "parallel-coordinates": (
      <svg viewBox="0 0 28 22" fill="none">
        <line x1="5" y1="2" x2="5" y2="20" stroke={color} strokeWidth="1"/><line x1="12" y1="2" x2="12" y2="20" stroke={color} strokeWidth="1"/><line x1="19" y1="2" x2="19" y2="20" stroke={color} strokeWidth="1"/><line x1="25" y1="2" x2="25" y2="20" stroke={color} strokeWidth="1"/>
        <polyline points="5,15 12,6 19,12 25,4" stroke={accent} strokeWidth="1.4" fill="none"/><polyline points="5,8 12,14 19,5 25,16" stroke={accent} strokeOpacity="0.55" strokeWidth="1.4" fill="none"/>
      </svg>
    ),
    "contour": (
      <svg viewBox="0 0 28 22" fill="none">
        <ellipse cx="14" cy="11" rx="11" ry="8" stroke={accent} strokeOpacity="0.35" strokeWidth="1.2" fill="none"/><ellipse cx="14" cy="11" rx="7.5" ry="5.2" stroke={accent} strokeOpacity="0.6" strokeWidth="1.2" fill="none"/><ellipse cx="14" cy="11" rx="4" ry="2.6" stroke={accent} strokeWidth="1.4" fill={accent} fillOpacity="0.3"/>
      </svg>
    ),
    "surface": (
      <svg viewBox="0 0 28 22" fill="none">
        <path d="M2,15 L9,19 L26,13 L19,9 Z" stroke={color} strokeWidth="0.8" fill={accent} fillOpacity="0.15"/><path d="M2,15 Q8,4 14,12 T26,13" stroke={accent} strokeWidth="1.4" fill="none"/><path d="M9,19 Q14,6 19,14 T19,9" stroke={accent} strokeOpacity="0.5" strokeWidth="1.2" fill="none"/><path d="M6,17 Q12,5 17,11" stroke={accent} strokeOpacity="0.4" strokeWidth="1" fill="none"/>
      </svg>
    ),
    "flow-map": (
      <svg viewBox="0 0 28 22" fill="none">
        <path d="M4,16 Q10,2 24,6" stroke={accent} strokeWidth="2" fill="none"/><path d="M5,18 Q14,12 22,17" stroke={accent} strokeOpacity="0.55" strokeWidth="1.4" fill="none"/>
        <circle cx="4" cy="16" r="2.4" fill={accent}/><circle cx="24" cy="6" r="2.8" fill={accent}/><circle cx="22" cy="17" r="1.8" fill={accent} fillOpacity="0.6"/>
      </svg>
    ),
    "layered-map": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="3" width="24" height="16" rx="1.5" stroke={color} strokeWidth="0.8" fill="none"/>
        <circle cx="10" cy="11" r="6" fill={accent} fillOpacity="0.18"/><circle cx="10" cy="11" r="3" fill={accent} fillOpacity="0.25"/>
        <path d="M10,11 Q16,4 22,8" stroke={accent} strokeWidth="1.4" fill="none"/><circle cx="10" cy="11" r="1.6" fill={accent}/><circle cx="22" cy="8" r="2" fill={accent}/>
      </svg>
    ),
    "shape-map": (
      <svg viewBox="0 0 28 22" fill="none">
        <path d="M3,6 L11,3 L14,9 L8,14 L3,12 Z" fill={accent} fillOpacity="0.7" stroke={color} strokeWidth="0.8"/><path d="M14,9 L11,3 L20,4 L24,10 L18,13 Z" fill={accent} fillOpacity="0.4" stroke={color} strokeWidth="0.8"/><path d="M8,14 L14,9 L18,13 L16,19 L9,19 Z" fill={accent} fillOpacity="0.25" stroke={color} strokeWidth="0.8"/>
      </svg>
    ),
    "container": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="3" width="24" height="16" rx="2" stroke={color} strokeWidth="1" strokeDasharray="3 2" fill="none"/><rect x="5" y="6" width="5" height="10" rx="1" fill={accent} fillOpacity="0.6"/><rect x="11.5" y="6" width="5" height="10" rx="1" fill={accent} fillOpacity="0.45"/><rect x="18" y="6" width="5" height="10" rx="1" fill={accent} fillOpacity="0.3"/>
      </svg>
    ),
    "textbox": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="3" width="24" height="16" rx="1.5" stroke={color} strokeWidth="1" fill="none"/><line x1="6" y1="8" x2="22" y2="8" stroke={accent} strokeWidth="1.6"/><line x1="6" y1="12" x2="22" y2="12" stroke={color} strokeWidth="1.2"/><line x1="6" y1="15.5" x2="16" y2="15.5" stroke={color} strokeWidth="1.2"/>
      </svg>
    ),
    "image": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="3" y="3" width="22" height="16" rx="1.5" stroke={color} strokeWidth="1" fill="none"/><circle cx="9" cy="9" r="2" fill={accent}/><path d="M4,18 L11,11 L16,15 L20,11 L24,16" stroke={accent} strokeWidth="1.4" fill="none"/>
      </svg>
    ),
    "shape": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="3" y="4" width="11" height="9" rx="1" stroke={accent} strokeWidth="1.4" fill={accent} fillOpacity="0.25"/><circle cx="19" cy="14" r="5" stroke={color} strokeWidth="1.4" fill="none"/>
      </svg>
    ),
    "webpage": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="3" width="24" height="16" rx="1.5" stroke={color} strokeWidth="1" fill="none"/><line x1="2" y1="7.5" x2="26" y2="7.5" stroke={color} strokeWidth="1"/><circle cx="5" cy="5.3" r="0.8" fill={accent}/><circle cx="8" cy="5.3" r="0.8" fill={accent}/><path d="M9,14 C12,10 16,10 19,14" stroke={accent} strokeWidth="1.3" fill="none"/>
      </svg>
    ),
    "spacer": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="3" y="8" width="22" height="6" rx="1" stroke={color} strokeWidth="1" strokeDasharray="2 2" fill="none"/><path d="M8,11 H20 M8,11 L10,9 M8,11 L10,13 M20,11 L18,9 M20,11 L18,13" stroke={accent} strokeWidth="1" fill="none"/>
      </svg>
    ),
    "download": (
      <svg viewBox="0 0 28 22" fill="none">
        <path d="M14,3 V13" stroke={accent} strokeWidth="2"/><path d="M9.5,9 L14,13.5 L18.5,9" stroke={accent} strokeWidth="2" fill="none"/><path d="M5,16 H23" stroke={color} strokeWidth="1.6"/>
      </svg>
    ),
    "qa": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="3" width="24" height="7" rx="3.5" stroke={color} strokeWidth="1"/><path d="M6,6.5 H16" stroke={accent} strokeWidth="1.4" strokeLinecap="round"/><circle cx="22" cy="6.5" r="1.4" fill={accent}/>
        <path d="M4,14 H20 M4,17.5 H14" stroke={color} strokeWidth="1.2" strokeLinecap="round"/><path d="M22,13 v3 M22,18 v0.5" stroke={accent} strokeWidth="1.6" strokeLinecap="round"/>
      </svg>
    ),
    "scorecard": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="3" width="24" height="16" rx="1.5" stroke={color} strokeWidth="1"/><path d="M5,7.5 H12 M5,11.5 H12 M5,15.5 H12" stroke={color} strokeWidth="1" strokeLinecap="round"/><circle cx="17" cy="7.5" r="1.4" fill={accent}/><circle cx="17" cy="11.5" r="1.4" fill={color}/><circle cx="17" cy="15.5" r="1.4" stroke={accent} strokeWidth="1"/><path d="M20,7.5 H23 M20,11.5 H23 M20,15.5 H23" stroke={color} strokeWidth="1" strokeLinecap="round"/>
      </svg>
    ),
    "writeback": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="3" width="24" height="16" rx="1.5" stroke={color} strokeWidth="1"/><path d="M2,8 H26 M2,13 H26 M11,3 V19" stroke={color} strokeWidth="0.8"/><rect x="13" y="9.2" width="11" height="3" rx="0.8" fill={accent}/><path d="M5,5.5 H8 M5,10.5 H8 M5,15.5 H8" stroke={color} strokeWidth="1" strokeLinecap="round"/>
      </svg>
    ),
    "navigator": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="5" width="7" height="5" rx="1.5" fill={accent}/><rect x="10.5" y="5" width="7" height="5" rx="1.5" stroke={accent} strokeWidth="1"/><rect x="19" y="5" width="7" height="5" rx="1.5" stroke={accent} strokeWidth="1"/>
        <path d="M5,15 L14,15 M10,13 L14,15 L10,17" stroke={color} strokeWidth="1.2" fill="none"/>
      </svg>
    ),
    "slicer": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="2" y="2" width="24" height="18" rx="1.5" stroke={color} strokeWidth="1" fill="none"/>
        <rect x="4" y="4.5" width="4" height="4" rx="0.5" stroke={accent} strokeWidth="1"/>
        <path d="M4.8,6.5 L5.8,7.5 L7.2,5.5" stroke={accent} strokeWidth="1" fill="none" strokeLinecap="round" strokeLinejoin="round"/>
        <line x1="10.5" y1="6.5" x2="24" y2="6.5" stroke={color} strokeWidth="1"/>
        <rect x="4" y="10.5" width="4" height="4" rx="0.5" stroke={color} strokeWidth="1"/>
        <line x1="10.5" y1="12.5" x2="24" y2="12.5" stroke={color} strokeWidth="1" opacity="0.6"/>
        <rect x="4" y="16.5" width="4" height="3" rx="0.5" stroke={color} strokeWidth="1" opacity="0.5"/>
        <line x1="10.5" y1="18" x2="20" y2="18" stroke={color} strokeWidth="1" opacity="0.4"/>
      </svg>
    ),
    "button": (
      <svg viewBox="0 0 28 22" fill="none">
        <rect x="3" y="6" width="22" height="10" rx="2" stroke={accent} strokeWidth="1.2" fill={accent} fillOpacity={0.12}/>
        <line x1="8" y1="11" x2="20" y2="11" stroke={accent} strokeWidth="1.4" strokeLinecap="round"/>
      </svg>
    ),
  };

  return (
    <div className="w-7 h-6 flex items-center justify-center">
      {icons[iconName] ?? (
        <svg viewBox="0 0 28 22" fill="none">
          <rect x="4" y="4" width="20" height="14" rx="2" stroke={color} strokeWidth="1" fill="none"/>
        </svg>
      )}
    </div>
  );
}

const CATEGORY_LABELS: Record<string, string> = {
  comparison: "Comparison",
  distribution: "Distribution",
  composition: "Composition",
  relationship: "Relationship",
  flow: "Flow",
  geographic: "Geographic",
  kpi: "KPI",
  tabular: "Tabular",
  controls: "Controls",
};

// Memoized: one string prop, renders a static ~40-chart-type icon grid that can
// never change without a code deploy — bails on any Dashboard re-render
// (widget edit, drag-end, filter change, etc.).
//   variant "column": its own column beside the canvas, with a "Charts" header.
//   variant "rail":   the Charts tab of the editor's shared rail, which draws the header and the border (editorDock.ts).
export const ChartTypePalette = memo(function ChartTypePalette({ variant = "column" }: { variant?: "column" | "rail" }) {
  const handleDragStart = (e: React.DragEvent, chartKey: string) => {
    e.dataTransfer.setData("application/chart-type", chartKey);
    e.dataTransfer.effectAllowed = "copy";
  };

  return (
    <TooltipProvider delayDuration={400}>
      <div className={variant === "rail" ? "flex h-full w-full flex-col overflow-hidden" : "w-48 bg-studio-sidebar border-r border-studio-border flex flex-col shrink-0 overflow-hidden"}>
        {variant === "column" && (
          <div className="px-3 py-2 text-[10px] font-semibold uppercase text-muted-foreground tracking-wider border-b border-studio-border">
            Charts
          </div>
        )}
        <div className="flex-1 overflow-y-auto py-1">
          {CHART_CATEGORIES.map((cat) => {
            const charts = CHART_REGISTRY.filter((c) => c.category === cat);
            if (charts.length === 0) return null;
            return (
              <div key={cat} className="mb-1">
                <div className="px-3 pt-2 pb-1 text-[9px] uppercase tracking-wider text-muted-foreground/50 font-medium">
                  {CATEGORY_LABELS[cat]}
                </div>
                <div className="grid grid-cols-3 gap-0.5 px-1.5">
                  {charts.map((chart) => (
                    <Tooltip key={chart.key}>
                      <TooltipTrigger asChild>
                        <div
                          draggable={!chart.comingSoon}
                          onDragStart={(e) =>
                            !chart.comingSoon && handleDragStart(e, chart.key)
                          }
                          className={[
                            "flex min-w-0 flex-col items-center gap-0.5 rounded px-0.5 py-1.5",
                            "transition-colors select-none",
                            chart.comingSoon
                              ? "opacity-35 cursor-not-allowed"
                              : "hover:bg-muted cursor-grab active:cursor-grabbing",
                          ].join(" ")}
                        >
                          <ChartIcon
                            iconName={chart.iconName}
                            disabled={chart.comingSoon}
                          />
                          <span
                            className={[
                              "w-full text-[9px] text-center leading-[1.15] line-clamp-3 break-words [text-wrap:balance]",
                              chart.comingSoon
                                ? "text-muted-foreground/30"
                                : "text-muted-foreground",
                            ].join(" ")}
                          >
                            {chart.label}
                          </span>
                        </div>
                      </TooltipTrigger>
                      <TooltipContent side="right" className="text-xs max-w-40">
                        <p className="font-medium">{chart.label}</p>
                        <p className="text-muted-foreground text-[10px]">
                          {chart.comingSoon
                            ? "Coming soon"
                            : chart.description}
                        </p>
                      </TooltipContent>
                    </Tooltip>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </TooltipProvider>
  );
});