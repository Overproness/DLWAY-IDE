// Entry of the Studio frame (studio.html). bootstrap must stay the first import.
import './bootstrap';
import './studio.css';
import ReactDOM from 'react-dom/client';
import { StudioApp } from './StudioApp';

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(<StudioApp />);
