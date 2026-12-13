// Nome de exibição de cada perfil de usuário.
const ROTULOS: Record<string, string> = {
  super_admin: 'Super Admin',
  admin: 'Administrador',
  secom: 'SECOM',
  secretaria: 'Secretaria',
  imprensa: 'Imprensa',
};

export const rotuloPerfil = (role: string): string => ROTULOS[role] || role;
