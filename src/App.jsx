import { Toaster } from "@/components/ui/toaster";
import { Toaster as SonnerToaster } from "sonner";
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClientInstance } from '@/lib/query-client';
import { BrowserRouter as Router, Route, Routes } from 'react-router-dom';
import PageNotFound from './lib/PageNotFound';
import ScrollToTop from './components/ScrollToTop';
import AppLayout from '@/components/layout/AppLayout';
import NewSale from '@/pages/NewSale';
import Orders from '@/pages/Orders';
import Inventory from '@/pages/Inventory';
import Ingredients from '@/pages/Ingredients';
import Recipes from '@/pages/Recipes';
import Products from '@/pages/Products';
import Containers from '@/pages/Containers';
import CashCut from '@/pages/CashCut';
import Reports from '@/pages/Reports';
import Config from '@/pages/Config';

function App() {
  return (
    <QueryClientProvider client={queryClientInstance}>
      <Router>
        <ScrollToTop />
        <Routes>
          <Route element={<AppLayout />}>
            <Route path="/" element={<NewSale />} />
            <Route path="/ordenes" element={<Orders />} />
            <Route path="/inventariar" element={<Inventory />} />
            <Route path="/productos" element={<Products />} />
            <Route path="/ingredientes" element={<Ingredients />} />
            <Route path="/recetas" element={<Recipes />} />
            <Route path="/recipientes" element={<Containers />} />
            <Route path="/corte" element={<CashCut />} />
            <Route path="/reportes" element={<Reports />} />
            <Route path="/config" element={<Config />} />
          </Route>
          <Route path="*" element={<PageNotFound />} />
        </Routes>
      </Router>
      <Toaster />
      <SonnerToaster position="top-center" richColors />
    </QueryClientProvider>
  );
}

export default App;
