import React, { useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { CRMProvider, useCRM, type ViewType } from './context/CRMContext';
import { Header } from './components/Header';
import { Sidebar } from './components/Sidebar';
import { MobileBottomNav } from './components/MobileBottomNav';

// Views
import { DashboardView } from './views/DashboardView';
import { SalesFunnelView } from './views/SalesFunnelView';
import { KanbanView } from './views/KanbanView';
import { ChatView } from './views/ChatView';
import { ProductsView } from './views/ProductsView';
import { AILanguageView } from './views/AILanguageView';
import { AIKnowledgeHubView } from './views/AIKnowledgeHubView';
import { FollowUpView } from './views/FollowUpView';
import { PostSaleView } from './views/PostSaleView';
import { SettingsView } from './views/SettingsView';
import { DevAdminView } from './views/DevAdminView';
import { TeamView } from './views/TeamView';
import { LoginView } from './views/LoginView';

/** Telas de configuração/playbook: somente ADMIN. */
const ADMIN_ONLY_VIEWS: ViewType[] = ['settings', 'ai_config', 'ai_learnings', 'team'];

const SplashScreen: React.FC = () => (
  <div className="min-h-screen bg-[#FAF8F5] flex flex-col items-center justify-center gap-4">
    <div className="w-14 h-14 rounded-full border border-gray-200 overflow-hidden bg-white flex items-center justify-center shadow-sm">
      <img
        src="/logo-malas-slz.jpg"
        alt="Malas SLZ"
        className="w-full h-full object-cover"
        onError={(event) => {
          (event.currentTarget as HTMLElement).style.display = 'none';
        }}
      />
    </div>
    <div className="flex items-center gap-2 text-xs font-semibold text-gray-500">
      <span className="w-4 h-4 rounded-full border-2 border-brand-500 border-t-transparent animate-spin" />
      Abrindo o CRM...
    </div>
  </div>
);

const MainContent: React.FC = () => {
  const { currentView, setCurrentView } = useCRM();
  const { canAdmin, canDev } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Defesa em profundidade: mesmo com estado antigo/URL manual, SELLER não abre telas de admin.
  useEffect(() => {
    const blockedByRole = ADMIN_ONLY_VIEWS.includes(currentView) && !canAdmin;
    const blockedDev = currentView === 'dev_admin' && !canDev;
    if (blockedByRole || blockedDev) {
      setCurrentView('dashboard');
    }
  }, [currentView, canAdmin, canDev, setCurrentView]);

  const renderView = () => {
    switch (currentView) {
      case 'dashboard':
        return <DashboardView />;
      case 'funnel':
        return <SalesFunnelView />;
      case 'kanban':
        return <KanbanView />;
      case 'chats':
        return <ChatView />;
      case 'products':
        return <ProductsView />;
      case 'ai_config':
        return canAdmin ? <AILanguageView /> : <DashboardView />;
      case 'ai_learnings':
        return canAdmin ? <AIKnowledgeHubView /> : <DashboardView />;
      case 'team':
        return canAdmin ? <TeamView /> : <DashboardView />;
      case 'follow_up':
        return <FollowUpView />;
      case 'post_sale':
        return <PostSaleView />;
      case 'settings':
        return canAdmin ? <SettingsView /> : <DashboardView />;
      case 'dev_admin':
        return canDev ? <DevAdminView /> : <DashboardView />;
      default:
        return <DashboardView />;
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF8F5] flex flex-col text-graphite-900 font-sans">
      <Header onOpenMobileMenu={() => setMobileMenuOpen(true)} />

      <div className="flex-1 flex max-w-7xl w-full mx-auto">
        <Sidebar
          mobileOpen={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />

        <main className="flex-1 p-4 sm:p-6 lg:p-8 min-w-0 overflow-y-auto">
          {renderView()}
        </main>
      </div>

      <MobileBottomNav />
    </div>
  );
};

/** Splash → LoginView → aplicação (com CRMProvider só depois da autenticação). */
const AuthGate: React.FC = () => {
  const { user, loading } = useAuth();

  if (loading) return <SplashScreen />;
  if (!user) return <LoginView />;

  return (
    <CRMProvider key={user.id}>
      <MainContent />
    </CRMProvider>
  );
};

export default function App() {
  return (
    <AuthProvider>
      <AuthGate />
    </AuthProvider>
  );
}
