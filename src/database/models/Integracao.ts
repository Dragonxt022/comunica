import { DataTypes, Model } from 'sequelize';
import sequelize from '../../config/database.ts';

// Credencial de integração (assistentes de IA e afins). O token nunca é gravado: só o hash.
class Integracao extends Model {
  public id!: number;
  public nome!: string;
  public municipio_id!: number;
  public prefixo!: string;
  public token_hash!: string | null; // null = registro da chave legada (API_KEY)
  public permissoes!: string;        // JSON: string[]
  public usuario_id!: number;        // usuário técnico que assina o histórico
  public expira_em!: Date | null;
  public revogada_em!: Date | null;
  public ultimo_uso_em!: Date | null;
}

Integracao.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    nome: { type: DataTypes.STRING, allowNull: false },
    municipio_id: { type: DataTypes.INTEGER, allowNull: false },
    prefixo: { type: DataTypes.STRING(32), allowNull: false, unique: true },
    token_hash: { type: DataTypes.STRING(64), allowNull: true },
    permissoes: { type: DataTypes.TEXT, allowNull: false },
    usuario_id: { type: DataTypes.INTEGER, allowNull: false },
    expira_em: { type: DataTypes.DATE, allowNull: true },
    revogada_em: { type: DataTypes.DATE, allowNull: true },
    ultimo_uso_em: { type: DataTypes.DATE, allowNull: true },
  },
  { sequelize, modelName: 'Integracao', tableName: 'integracoes' }
);

export default Integracao;
