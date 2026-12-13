import { DataTypes, Model } from 'sequelize';
import sequelize from '../../config/database.ts';

// Chaves de idempotência: o índice único impede criar duas vezes a mesma solicitação.
class IntegracaoRequisicao extends Model {
  public id!: number;
  public integracao_id!: number;
  public chave!: string;
  public corpo_hash!: string;
  public solicitacao_id!: number;
}

IntegracaoRequisicao.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    integracao_id: { type: DataTypes.INTEGER, allowNull: false },
    chave: { type: DataTypes.STRING(128), allowNull: false },
    corpo_hash: { type: DataTypes.STRING(64), allowNull: false },
    solicitacao_id: { type: DataTypes.INTEGER, allowNull: false },
  },
  {
    sequelize,
    modelName: 'IntegracaoRequisicao',
    tableName: 'integracao_requisicoes',
    indexes: [{ unique: true, fields: ['integracao_id', 'chave'] }],
  }
);

export default IntegracaoRequisicao;
