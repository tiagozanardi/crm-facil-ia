import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  ExternalLink,
  Loader2,
  Mail,
  MessageCircle,
  Pencil,
  RefreshCw,
  ShieldCheck,
  UserCheck,
  UserPlus,
  Users,
  UserX,
  X,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { useCRM } from '../context/CRMContext';
import { ApiRequestError, apiService } from '../services/api';
import type { TeamUser, UserRole } from '../types';

const ROLE_META: Record<UserRole, { label: string; className: string }> = {
  ADMIN: {
    label: 'Administrador',
    className: 'bg-brand-50 text-brand-700 border-brand-200',
  },
  SELLER: {
    label: 'Vendedor',
    className: 'bg-sky-50 text-sky-700 border-sky-200',
  },
  DEV: {
    label: 'Desenvolvedor',
    className: 'bg-purple-50 text-purple-700 border-purple-200',
  },
};

const GOOGLE_CONSOLE_URL = 'https://console.cloud.google.com/auth/audience';

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiRequestError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return 'Não foi possível concluir a ação. Tente novamente.';
}

interface InviteForm {
  name: string;
  email: string;
  role: UserRole;
  devAccess: boolean;
}

const EMPTY_INVITE: InviteForm = { name: '', email: '', role: 'SELLER', devAccess: false };

export const TeamView: React.FC = () => {
  const { user: me } = useAuth();
  const { addNotification } = useCRM();
  /** Só quem já vê a Área Dev pode conceder esse acesso a outro usuário. */
  const canManageDevAccess = me?.role === 'ADMIN' && me.devAccess === true;

  const [users, setUsers] = useState<TeamUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [inviteOpen, setInviteOpen] = useState(false);
  const [invite, setInvite] = useState<InviteForm>(EMPTY_INVITE);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);

  const [editing, setEditing] = useState<TeamUser | null>(null);
  const [editForm, setEditForm] = useState<InviteForm>(EMPTY_INVITE);
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const [deactivating, setDeactivating] = useState<TeamUser | null>(null);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [shareUser, setShareUser] = useState<TeamUser | null>(null);
  const [shareCopied, setShareCopied] = useState(false);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const data = await apiService.getTeamUsers();
        setUsers(data);
        setError(null);
      } catch (loadError) {
        setError(errorMessage(loadError));
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const stats = useMemo(() => {
    const active = users.filter((item) => item.active).length;
    return {
      total: users.length,
      active,
      inactive: users.length - active,
      admins: users.filter((item) => item.active && item.role === 'ADMIN').length,
    };
  }, [users]);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.origin);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      addNotification('⚠️ Não foi possível copiar o link. Copie da barra do navegador.');
    }
  };

  const openInvite = () => {
    setInvite(EMPTY_INVITE);
    setInviteError(null);
    setInviteOpen(true);
  };

  const handleInvite = async (event: React.FormEvent) => {
    event.preventDefault();
    setInviteBusy(true);
    setInviteError(null);

    try {
      const created = await apiService.inviteTeamUser({
        name: invite.name.trim() || undefined,
        email: invite.email.trim(),
        role: invite.role,
        ...(canManageDevAccess && invite.role === 'ADMIN'
          ? { devAccess: invite.devAccess }
          : {}),
      });
      setInviteOpen(false);
      setInvite(EMPTY_INVITE);
      await load(true);
      setShareUser(created);
      setShareCopied(false);
      addNotification(
        `Convite criado para ${created.email}. Copie a mensagem e envie para a pessoa.`,
      );
    } catch (inviteFailure) {
      setInviteError(errorMessage(inviteFailure));
    } finally {
      setInviteBusy(false);
    }
  };

  const openEdit = (target: TeamUser) => {
    setEditing(target);
    setEditForm({
      name: target.name,
      email: target.email,
      role: target.role,
      devAccess: target.devAccess,
    });
    setEditError(null);
  };

  const handleEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editing) return;

    setEditBusy(true);
    setEditError(null);

    try {
      const isSelf = editing.id === me?.id;
      const updated = await apiService.updateTeamUser(editing.id, {
        name: editForm.name.trim(),
        ...(isSelf ? {} : { role: editForm.role }),
        ...(!isSelf && canManageDevAccess && editForm.role === 'ADMIN'
          ? { devAccess: editForm.devAccess }
          : {}),
      });
      setUsers((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setEditing(null);
      addNotification('Dados do usuário atualizados.');
    } catch (editFailure) {
      setEditError(errorMessage(editFailure));
    } finally {
      setEditBusy(false);
    }
  };

  const applyActive = async (target: TeamUser, active: boolean) => {
    setActionBusyId(target.id);
    try {
      const updated = await apiService.updateTeamUser(target.id, { active });
      setUsers((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      addNotification(
        active
          ? `Acesso de ${updated.name} reativado.`
          : `Acesso de ${updated.name} desativado. A sessão cai na hora.`,
      );
      setDeactivating(null);
    } catch (activeFailure) {
      addNotification(`⚠️ ${errorMessage(activeFailure)}`);
    } finally {
      setActionBusyId(null);
    }
  };

  const openShare = (target: TeamUser) => {
    setShareUser(target);
    setShareCopied(false);
  };

  const inviteMessage = shareUser
    ? `Olá, ${shareUser.name}! 👋\n\nSeu acesso ao CRM Fácil da Malas SLZ está liberado.\n\nPara entrar:\n1. Abra ${window.location.origin}\n2. Clique em "Fazer Login com o Google"\n3. Use a conta ${shareUser.email}\n\nQualquer dúvida, é só me chamar.`
    : '';

  const copyInviteMessage = async () => {
    if (!shareUser) return;
    try {
      await navigator.clipboard.writeText(inviteMessage);
      setShareCopied(true);
      window.setTimeout(() => setShareCopied(false), 2500);
      addNotification('Mensagem copiada. Cole no WhatsApp ou no e-mail.');
    } catch {
      addNotification('⚠️ Não foi possível copiar. Selecione o texto e copie manualmente.');
    }
  };

  const shareWhatsApp = () => {
    window.open(
      `https://wa.me/?text=${encodeURIComponent(inviteMessage)}`,
      '_blank',
      'noopener,noreferrer',
    );
  };

  const shareEmail = () => {
    if (!shareUser) return;
    const subject = encodeURIComponent('Acesso ao CRM Fácil - Malas SLZ');
    const body = encodeURIComponent(inviteMessage);
    window.location.href = `mailto:${encodeURIComponent(shareUser.email)}?subject=${subject}&body=${body}`;
  };

  return (
    <div className="space-y-6 pb-20 md:pb-6">
      {/* Cabeçalho */}
      <div className="bg-white rounded-2xl p-5 border border-gray-100 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-graphite-900 flex items-center gap-2">
            <Users className="w-5 h-5 text-brand-500" />
            Equipe & Convites
          </h2>
          <p className="text-xs text-gray-500 mt-1 max-w-2xl">
            Quem pode entrar no CRM. O acesso é por convite: o e-mail precisa estar nesta lista e
            a pessoa entra com a conta Google.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void copyLink()}
            className="px-3 py-2 rounded-xl bg-white border border-gray-200 text-gray-700 text-xs font-semibold hover:bg-gray-50 flex items-center gap-1.5 transition-colors"
            title="Copiar o endereço do CRM para enviar ao convidado"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? 'Link copiado' : 'Copiar link do CRM'}
          </button>

          <button
            type="button"
            onClick={() => void load(true)}
            disabled={loading}
            className="p-2 rounded-xl bg-white border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-50"
            title="Recarregar a equipe"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>

          <button
            type="button"
            onClick={openInvite}
            className="px-3.5 py-2 rounded-xl bg-brand-500 text-white text-xs font-bold hover:bg-brand-600 flex items-center gap-1.5 shadow-xs transition-colors"
          >
            <UserPlus className="w-4 h-4" />
            Convidar pessoa
          </button>
        </div>
      </div>

      {/* Métricas */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl p-4 border border-gray-100 shadow-xs">
          <span className="text-xs font-medium text-gray-500">Pessoas na equipe</span>
          <div className="text-2xl font-bold text-graphite-900 mt-1">{stats.total}</div>
          <span className="text-[11px] text-gray-400">convites cadastrados</span>
        </div>
        <div className="bg-white rounded-xl p-4 border border-gray-100 shadow-xs">
          <span className="text-xs font-medium text-gray-500">Acessos ativos</span>
          <div className="text-2xl font-bold text-emerald-600 mt-1">{stats.active}</div>
          <span className="text-[11px] text-gray-400">podem entrar agora</span>
        </div>
        <div className="bg-white rounded-xl p-4 border border-gray-100 shadow-xs">
          <span className="text-xs font-medium text-gray-500">Desativados</span>
          <div className="text-2xl font-bold text-gray-500 mt-1">{stats.inactive}</div>
          <span className="text-[11px] text-gray-400">sem acesso, histórico mantido</span>
        </div>
        <div className="bg-white rounded-xl p-4 border border-gray-100 shadow-xs">
          <span className="text-xs font-medium text-gray-500">Administradores</span>
          <div className="text-2xl font-bold text-brand-600 mt-1">{stats.admins}</div>
          <span className="text-[11px] text-gray-400">acesso total ao CRM</span>
        </div>
      </div>

      {/* Como funciona o convite */}
      <div className="flex items-start gap-2 text-[11px] text-sky-800 bg-sky-50 border border-sky-200 rounded-xl p-3">
        <Mail className="w-4 h-4 mt-0.5 shrink-0 text-sky-600" />
        <div className="space-y-1">
          <p>
            <strong>O CRM não envia e-mail.</strong> Depois de convidar, avise a pessoa para abrir
            o link do CRM e clicar em <strong>Fazer Login com o Google</strong> usando exatamente
            este e-mail.
          </p>
          <p>
            Enquanto o app estiver em <strong>Testing</strong> no Google, adicione o Gmail em{' '}
            <strong>Test users</strong> (até 100). Ao publicar o app, essa etapa deixa de ser
            necessária — o convite do CRM continua obrigatório.
          </p>
          <a
            href={GOOGLE_CONSOLE_URL}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-bold underline hover:opacity-80"
          >
            Abrir Google Auth Platform
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl p-3">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
          <div className="flex-1">
            <p>{error}</p>
            <button
              type="button"
              onClick={() => void load()}
              className="mt-1 font-bold underline hover:opacity-80"
            >
              Tentar novamente
            </button>
          </div>
        </div>
      )}

      {/* Lista */}
      <div className="bg-white rounded-2xl border border-gray-100 shadow-xs overflow-hidden">
        <div className="px-5 py-3.5 border-b border-gray-100 flex items-center justify-between">
          <h3 className="text-xs font-bold text-graphite-900">Pessoas com acesso</h3>
          <span className="text-[10px] text-gray-400">
            {stats.active} ativo{stats.active === 1 ? '' : 's'} · {stats.inactive} inativo
            {stats.inactive === 1 ? '' : 's'}
          </span>
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-gray-500">
            <Loader2 className="w-4 h-4 animate-spin" />
            Carregando equipe...
          </div>
        ) : users.length === 0 ? (
          <div className="py-12 px-6 text-center space-y-2">
            <Users className="w-8 h-8 text-gray-300 mx-auto" />
            <p className="text-sm font-semibold text-gray-700">Nenhum usuário cadastrado</p>
            <p className="text-xs text-gray-500">
              Clique em <strong>Convidar pessoa</strong> para liberar o primeiro acesso.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-gray-100">
            {users.map((member) => {
              const isSelf = member.id === me?.id;
              const role = ROLE_META[member.role];
              const busy = actionBusyId === member.id;

              return (
                <div
                  key={member.id}
                  className={`px-4 sm:px-5 py-4 flex flex-col lg:flex-row lg:items-center gap-3 lg:gap-4 ${
                    member.active ? '' : 'bg-gray-50/60'
                  }`}
                >
                  {/* Avatar + identidade */}
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="w-10 h-10 rounded-full bg-brand-50 border border-brand-200 overflow-hidden flex items-center justify-center text-xs font-bold text-brand-600 shrink-0">
                      {member.avatarUrl ? (
                        <img
                          src={member.avatarUrl}
                          alt={member.name}
                          className="w-full h-full object-cover"
                          referrerPolicy="no-referrer"
                          onError={(event) => {
                            (event.currentTarget as HTMLElement).style.display = 'none';
                          }}
                        />
                      ) : (
                        initials(member.name)
                      )}
                    </div>

                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-sm font-bold text-graphite-900 truncate">
                          {member.name}
                        </span>
                        {isSelf && (
                          <span className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-600 text-[9px] font-bold uppercase">
                            Você
                          </span>
                        )}
                        {member.role === 'ADMIN' && (
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                        )}
                      </div>
                      <div className="flex items-center gap-1 text-[11px] text-gray-500 truncate">
                        <Mail className="w-3 h-3 shrink-0" />
                        <span className="truncate">{member.email}</span>
                      </div>
                    </div>
                  </div>

                  {/* Papel + status + último login */}
                  <div className="flex flex-wrap items-center gap-2 lg:w-[330px]">
                    <span
                      className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${role.className}`}
                    >
                      {role.label}
                    </span>

                    {(member.role === 'DEV' || member.devAccess) && (
                      <span
                        className="px-2 py-0.5 rounded-full border text-[10px] font-bold bg-slate-100 text-slate-700 border-slate-200"
                        title="Acesso aos logs e ao diagnóstico de desenvolvedor"
                      >
                        Logs Dev
                      </span>
                    )}

                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold ${
                        member.active
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-gray-100 text-gray-500 border-gray-200'
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          member.active ? 'bg-emerald-500' : 'bg-gray-400'
                        }`}
                      />
                      {member.active ? 'Ativo' : 'Desativado'}
                    </span>

                    <span
                      className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold ${
                        member.googleConnected
                          ? 'bg-sky-50 text-sky-700 border-sky-200'
                          : 'bg-amber-50 text-amber-700 border-amber-200'
                      }`}
                      title={
                        member.googleConnected
                          ? 'Conta Google já vinculada'
                          : 'Ainda não fez o primeiro login'
                      }
                    >
                      {member.googleConnected ? 'Google vinculado' : 'Sem login ainda'}
                    </span>

                    <span className="text-[10px] text-gray-400 w-full lg:w-auto">
                      {member.lastLoginAt ? `Último login: ${member.lastLoginAt}` : 'Nunca entrou'}
                    </span>
                  </div>

                  {/* Ações */}
                  <div className="flex items-center gap-1.5 lg:justify-end shrink-0">
                    {member.active && !isSelf && (
                      <button
                        type="button"
                        onClick={() => openShare(member)}
                        className="px-2.5 py-1.5 rounded-lg bg-white border border-brand-200 text-brand-700 text-[11px] font-semibold hover:bg-brand-50 flex items-center gap-1"
                        title="Gerar mensagem de convite para WhatsApp/e-mail"
                      >
                        <Mail className="w-3 h-3" />
                        Enviar convite
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => openEdit(member)}
                      className="px-2.5 py-1.5 rounded-lg bg-white border border-gray-200 text-gray-700 text-[11px] font-semibold hover:bg-gray-50 flex items-center gap-1"
                    >
                      <Pencil className="w-3 h-3" />
                      Editar
                    </button>

                    {isSelf ? (
                      <span
                        className="px-2.5 py-1.5 text-[10px] text-gray-400"
                        title="Você não pode desativar o próprio acesso"
                      >
                        Seu acesso
                      </span>
                    ) : member.active ? (
                      <button
                        type="button"
                        onClick={() => setDeactivating(member)}
                        disabled={busy}
                        className="px-2.5 py-1.5 rounded-lg bg-white border border-gray-200 text-gray-600 text-[11px] font-semibold hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 disabled:opacity-50 flex items-center gap-1"
                      >
                        {busy ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <UserX className="w-3 h-3" />
                        )}
                        Desativar
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void applyActive(member, true)}
                        disabled={busy}
                        className="px-2.5 py-1.5 rounded-lg bg-white border border-emerald-200 text-emerald-700 text-[11px] font-semibold hover:bg-emerald-50 disabled:opacity-50 flex items-center gap-1"
                      >
                        {busy ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <UserCheck className="w-3 h-3" />
                        )}
                        Ativar
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Modal de convite */}
      {inviteOpen && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="invite-title"
            className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-gray-200"
          >
            <div className="flex items-center justify-between pb-3 border-b border-gray-100">
              <h3 id="invite-title" className="text-sm font-bold text-gray-900 flex items-center gap-2">
                <UserPlus className="w-4 h-4 text-brand-500" />
                Convidar pessoa
              </h3>
              <button
                type="button"
                onClick={() => setInviteOpen(false)}
                className="p-1 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100"
                aria-label="Fechar"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={(event) => void handleInvite(event)} className="pt-4 space-y-3">
              <div>
                <label className="text-[11px] font-semibold text-gray-700" htmlFor="invite-name">
                  Nome (opcional)
                </label>
                <input
                  id="invite-name"
                  type="text"
                  value={invite.name}
                  onChange={(event) => setInvite((prev) => ({ ...prev, name: event.target.value }))}
                  placeholder="Como aparece no CRM"
                  maxLength={80}
                  className="w-full mt-1 px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500"
                />
              </div>

              <div>
                <label className="text-[11px] font-semibold text-gray-700" htmlFor="invite-email">
                  E-mail da conta Google
                </label>
                <input
                  id="invite-email"
                  type="email"
                  value={invite.email}
                  onChange={(event) => setInvite((prev) => ({ ...prev, email: event.target.value }))}
                  placeholder="pessoa@gmail.com"
                  required
                  autoFocus
                  className="w-full mt-1 px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500"
                />
                <p className="text-[10px] text-gray-400 mt-1">
                  Precisa ser o e-mail exato da conta Google que a pessoa vai usar.
                </p>
              </div>

              <div>
                <label className="text-[11px] font-semibold text-gray-700" htmlFor="invite-role">
                  Papel
                </label>
                <select
                  id="invite-role"
                  value={invite.role}
                  onChange={(event) => {
                    const role = event.target.value as UserRole;
                    setInvite((prev) => ({
                      ...prev,
                      role,
                      devAccess: role === 'ADMIN' ? prev.devAccess : false,
                    }));
                  }}
                  className="w-full mt-1 px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500"
                >
                  <option value="SELLER">Vendedor — atendimento e produtos (leitura)</option>
                  <option value="DEV">Desenvolvedor — logs/diagnóstico + leitura</option>
                  <option value="ADMIN">Administrador — acesso total</option>
                </select>
              </div>

              {canManageDevAccess && invite.role === 'ADMIN' && (
                <label className="flex items-start gap-2 rounded-lg border border-gray-200 bg-gray-50 p-2.5 text-[11px] text-gray-700">
                  <input
                    type="checkbox"
                    checked={invite.devAccess}
                    onChange={(event) =>
                      setInvite((prev) => ({ ...prev, devAccess: event.target.checked }))
                    }
                    className="mt-0.5 h-3.5 w-3.5 accent-brand-500"
                  />
                  <span>
                    <strong>Acesso aos logs de desenvolvedor</strong>
                    <br />
                    <span className="text-gray-500">
                      Só marque para quem for dar suporte técnico. A pessoa verá a Área Dev
                      (logs, diagnóstico e consumo de tokens).
                    </span>
                  </span>
                </label>
              )}

              {inviteError && (
                <div className="flex items-start gap-2 text-[11px] text-red-700 bg-red-50 border border-red-200 rounded-lg p-2.5">
                  <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  <span>{inviteError}</span>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setInviteOpen(false)}
                  className="px-3 py-2 rounded-lg bg-gray-100 text-gray-700 text-xs font-semibold hover:bg-gray-200"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={inviteBusy || !invite.email.trim()}
                  className="px-4 py-2 rounded-lg bg-brand-500 text-white text-xs font-bold hover:bg-brand-600 disabled:opacity-50 flex items-center gap-1.5"
                >
                  {inviteBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <UserPlus className="w-3.5 h-3.5" />
                  )}
                  Criar convite
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal de edição */}
      {editing && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-title"
            className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-gray-200"
          >
            <div className="flex items-center justify-between pb-3 border-b border-gray-100">
              <h3 id="edit-title" className="text-sm font-bold text-gray-900 flex items-center gap-2">
                <Pencil className="w-4 h-4 text-brand-500" />
                Editar usuário
              </h3>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="p-1 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100"
                aria-label="Fechar"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={(event) => void handleEdit(event)} className="pt-4 space-y-3">
              <div>
                <label className="text-[11px] font-semibold text-gray-700" htmlFor="edit-name">
                  Nome
                </label>
                <input
                  id="edit-name"
                  type="text"
                  value={editForm.name}
                  onChange={(event) =>
                    setEditForm((prev) => ({ ...prev, name: event.target.value }))
                  }
                  required
                  maxLength={80}
                  className="w-full mt-1 px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500"
                />
              </div>

              <div>
                <label className="text-[11px] font-semibold text-gray-700" htmlFor="edit-email">
                  E-mail
                </label>
                <input
                  id="edit-email"
                  type="email"
                  value={editForm.email}
                  disabled
                  className="w-full mt-1 px-3 py-2 bg-gray-100 border border-gray-200 rounded-lg text-xs text-gray-500 cursor-not-allowed"
                />
                <p className="text-[10px] text-gray-400 mt-1">
                  O e-mail é a identidade do convite e não pode ser alterado.
                </p>
              </div>

              <div>
                <label className="text-[11px] font-semibold text-gray-700" htmlFor="edit-role">
                  Papel
                </label>
                <select
                  id="edit-role"
                  value={editForm.role}
                  disabled={editing.id === me?.id}
                  onChange={(event) => {
                    const role = event.target.value as UserRole;
                    setEditForm((prev) => ({
                      ...prev,
                      role,
                      devAccess: role === 'ADMIN' ? prev.devAccess : false,
                    }));
                  }}
                  className="w-full mt-1 px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500"
                >
                  <option value="SELLER">Vendedor</option>
                  <option value="DEV">Desenvolvedor</option>
                  <option value="ADMIN">Administrador</option>
                </select>
                {editing.id === me?.id && (
                  <p className="text-[10px] text-amber-700 mt-1">
                    Você não pode alterar o seu próprio papel nem o acesso aos logs de dev.
                  </p>
                )}
              </div>

              {canManageDevAccess && editing.id !== me?.id && editForm.role === 'ADMIN' && (
                <label className="flex items-start gap-2 rounded-lg border border-gray-200 bg-gray-50 p-2.5 text-[11px] text-gray-700">
                  <input
                    type="checkbox"
                    checked={editForm.devAccess}
                    onChange={(event) =>
                      setEditForm((prev) => ({ ...prev, devAccess: event.target.checked }))
                    }
                    className="mt-0.5 h-3.5 w-3.5 accent-brand-500"
                  />
                  <span>
                    <strong>Acesso aos logs de desenvolvedor</strong>
                    <br />
                    <span className="text-gray-500">
                      Desmarque para o ADMIN ver tudo, menos a Área Dev (ex.: dono da loja).
                    </span>
                  </span>
                </label>
              )}

              {editError && (
                <div className="flex items-start gap-2 text-[11px] text-red-700 bg-red-50 border border-red-200 rounded-lg p-2.5">
                  <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  <span>{editError}</span>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="px-3 py-2 rounded-lg bg-gray-100 text-gray-700 text-xs font-semibold hover:bg-gray-200"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={editBusy || !editForm.name.trim()}
                  className="px-4 py-2 rounded-lg bg-brand-500 text-white text-xs font-bold hover:bg-brand-600 disabled:opacity-50 flex items-center gap-1.5"
                >
                  {editBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                  Salvar alterações
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirmação de desativação */}
      {deactivating && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="deactivate-title"
            className="bg-white rounded-2xl max-w-sm w-full p-5 shadow-2xl border border-gray-200 space-y-3"
          >
            <div className="flex items-center gap-2 text-rose-600">
              <UserX className="w-5 h-5" />
              <h3 id="deactivate-title" className="text-sm font-bold">
                Desativar o acesso?
              </h3>
            </div>
            <p className="text-xs text-gray-600 leading-relaxed">
              <strong>{deactivating.name}</strong> perderá o acesso ao CRM imediatamente. O
              histórico de atendimento é mantido e você pode reativar depois.
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDeactivating(null)}
                className="px-3 py-2 rounded-lg bg-gray-100 text-gray-700 text-xs font-semibold hover:bg-gray-200"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void applyActive(deactivating, false)}
                disabled={actionBusyId === deactivating.id}
                className="px-4 py-2 rounded-lg bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 disabled:opacity-50 flex items-center gap-1.5"
              >
                {actionBusyId === deactivating.id ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <UserX className="w-3.5 h-3.5" />
                )}
                Desativar acesso
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Convite compartilhável (WhatsApp/e-mail) */}
      {shareUser && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="share-title"
            className="bg-white rounded-2xl max-w-lg w-full p-5 shadow-2xl border border-gray-200"
          >
            <div className="flex items-center justify-between pb-3 border-b border-gray-100">
              <h3 id="share-title" className="text-sm font-bold text-gray-900 flex items-center gap-2">
                <Mail className="w-4 h-4 text-brand-500" />
                Convite para {shareUser.name}
              </h3>
              <button
                type="button"
                onClick={() => setShareUser(null)}
                className="p-1 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100"
                aria-label="Fechar"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-[11px] text-gray-500 mt-3">
              O envio automático de e-mail ainda não está configurado. Copie a mensagem ou abra
              direto no WhatsApp/e-mail — a pessoa entra com a conta Google dela.
            </p>

            <textarea
              readOnly
              value={inviteMessage}
              rows={9}
              onFocus={(event) => event.currentTarget.select()}
              className="mt-3 w-full px-3 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-[11px] leading-relaxed text-gray-700 resize-none focus:outline-none focus:ring-2 focus:ring-brand-500/20"
            />

            <div className="mt-2 flex items-start gap-1.5 text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2">
              <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span>
                Enquanto o app Google estiver em <strong>Testing</strong>, adicione{' '}
                <strong>{shareUser.email}</strong> em <strong>Test users</strong>; senão o Google
                bloqueia o login antes de chegar ao CRM.
              </span>
            </div>

            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setShareUser(null)}
                className="px-3 py-2 rounded-lg bg-gray-100 text-gray-700 text-xs font-semibold hover:bg-gray-200"
              >
                Fechar
              </button>
              <button
                type="button"
                onClick={shareEmail}
                className="px-3 py-2 rounded-lg bg-white border border-gray-200 text-gray-700 text-xs font-semibold hover:bg-gray-50 flex items-center gap-1.5"
              >
                <Mail className="w-3.5 h-3.5" />
                Abrir no e-mail
              </button>
              <button
                type="button"
                onClick={shareWhatsApp}
                className="px-3 py-2 rounded-lg bg-white border border-emerald-200 text-emerald-700 text-xs font-semibold hover:bg-emerald-50 flex items-center gap-1.5"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                Abrir no WhatsApp
              </button>
              <button
                type="button"
                onClick={() => void copyInviteMessage()}
                className="px-4 py-2 rounded-lg bg-brand-500 text-white text-xs font-bold hover:bg-brand-600 flex items-center gap-1.5"
              >
                {shareCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {shareCopied ? 'Copiado' : 'Copiar mensagem'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
